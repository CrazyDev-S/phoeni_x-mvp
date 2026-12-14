"""An uploaded email list, read into contacts.

The file is whatever the user has: an export from a CRM, a list someone typed,
a sheet with one address per row or several in a cell. So addresses are found
in every cell, and the header row - when there is one - only names the other
columns (name, company, website, title), matched loosely by its words.
"""

from __future__ import annotations

import csv
import io
import re
from dataclasses import dataclass, field

from email_validator import EmailNotValidError, validate_email

MAX_CONTACTS = 1000
MAX_BYTES = 10 * 1024 * 1024

ADDRESS = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")

# Header words, checked in this order: "Company website" is a website, "Company name" a company.
FIELDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("email", ("email", "e-mail", "mail", "emails")),
    ("website", ("website", "web", "site", "url", "domain", "homepage")),
    ("first_name", ("first", "firstname", "given")),
    ("last_name", ("last", "lastname", "surname", "family")),
    ("job_title", ("title", "position", "role", "designation", "job")),
    (
        "company_name",
        ("company", "organization", "organisation", "employer", "business", "account", "firm"),
    ),
    ("full_name", ("name", "contact", "person", "recipient", "full")),
)
# A profile link names the person, not the company's site.
NOT_A_WEBSITE = ("linkedin", "twitter", "facebook", "github", "instagram")

# Personal mail: the domain says nothing about where the person works.
PERSONAL_DOMAINS = frozenset(
    [
        "gmail.com",
        "googlemail.com",
        "yahoo.com",
        "ymail.com",
        "rocketmail.com",
        "hotmail.com",
        "outlook.com",
        "live.com",
        "msn.com",
        "icloud.com",
        "me.com",
        "mac.com",
        "aol.com",
        "proton.me",
        "protonmail.com",
        "pm.me",
        "gmx.com",
        "gmx.net",
        "gmx.de",
        "mail.com",
        "yandex.com",
        "yandex.ru",
        "zoho.com",
        "zohomail.com",
        "qq.com",
        "163.com",
        "126.com",
        "naver.com",
        "hey.com",
        "fastmail.com",
        "tutanota.com",
        "tuta.io",
        "rediffmail.com",
        "inbox.com",
        "mail.ru",
        "web.de",
        "t-online.de",
        "free.fr",
        "orange.fr",
        "laposte.net",
        "libero.it",
        "virgilio.it",
        "btinternet.com",
        "sky.com",
        "comcast.net",
        "verizon.net",
        "att.net",
        "sbcglobal.net",
        "bellsouth.net",
        "cox.net",
        "shaw.ca",
        "rogers.com",
        "hotmail.co.uk",
        "yahoo.co.uk",
        "yahoo.co.in",
        "yahoo.fr",
        "yahoo.de",
        "hotmail.fr",
        "live.co.uk",
        "outlook.fr",
        "seznam.cz",
        "wp.pl",
        "o2.pl",
    ]
)
# A shared inbox, read by whoever is on duty: greeted as the team.
ROLE_INBOXES = frozenset(
    [
        "info",
        "hello",
        "hi",
        "contact",
        "contacts",
        "team",
        "careers",
        "career",
        "jobs",
        "job",
        "hr",
        "recruiting",
        "recruitment",
        "recruiter",
        "talent",
        "hiring",
        "admin",
        "office",
        "support",
        "sales",
        "enquiries",
        "enquiry",
        "inquiries",
        "inquiry",
        "mail",
        "general",
        "people",
        "work",
        "apply",
        "applications",
        "hey",
        "founders",
        "partners",
        "press",
        "media",
        "marketing",
        "business",
        "bizdev",
        "help",
        "service",
    ]
)


class SheetError(ValueError):
    """The file cannot be read as an email list. The message is for the user."""


@dataclass
class Found:
    email: str
    sheet_row: int
    domain: str
    is_role_address: bool
    full_name: str = ""
    first_name: str = ""
    job_title: str = ""
    company_name: str = ""
    website: str = ""
    cells: dict[str, str] = field(default_factory=dict)


@dataclass
class Sheet:
    contacts: list[Found]
    rows: int
    invalid: int
    duplicates: int
    over_limit: int


def read(filename: str, data: bytes) -> Sheet:
    if len(data) > MAX_BYTES:
        raise SheetError("The file is over 10 MB. Split it into smaller lists.")
    name = filename.lower()
    if name.endswith((".xlsx", ".xlsm")):
        rows = _xlsx_rows(data)
    elif name.endswith((".csv", ".txt")):
        rows = _csv_rows(data)
    elif name.endswith(".xls"):
        raise SheetError(
            "This is the old Excel format. Save it as .xlsx (Excel Workbook) and upload that."
        )
    else:
        raise SheetError("Upload an Excel workbook (.xlsx) or a .csv file.")
    return contacts_in(rows)


def contacts_in(rows: list[list[str]]) -> Sheet:
    headers: list[str] = []
    columns: dict[int, str] = {}
    seen: set[str] = set()
    found: list[Found] = []
    invalid = duplicates = over = 0
    data_rows = 0

    for number, row in enumerate(rows, start=1):
        if not any(row):
            continue
        addresses = [a for cell in row for a in ADDRESS.findall(cell)]
        if not addresses:
            # The first row with words and no address that names a known column is the header.
            if not headers and (mapped := _columns(row)):
                headers, columns = row, mapped
            continue
        data_rows += 1
        known = {columns[i]: v.strip() for i, v in enumerate(row) if i in columns and v.strip()}
        cells = {
            (
                headers[i].strip() if i < len(headers) and headers[i].strip() else f"Column {i + 1}"
            ): v.strip()
            for i, v in enumerate(row)
            # The columns read into fields already show as those fields.
            if i not in columns and v.strip() and not ADDRESS.fullmatch(v.strip())
        }
        for raw in addresses:
            email = _valid(raw)
            if email is None:
                invalid += 1
                continue
            if email in seen:
                duplicates += 1
                continue
            if len(found) >= MAX_CONTACTS:
                over += 1
                continue
            seen.add(email)
            found.append(_contact(email, number, known, cells))
    return Sheet(
        contacts=found, rows=data_rows, invalid=invalid, duplicates=duplicates, over_limit=over
    )


def _contact(email: str, number: int, known: dict[str, str], cells: dict[str, str]) -> Found:
    local, domain = email.split("@", 1)
    role = _role(local)
    first = known.get("first_name", "")
    full = known.get("full_name", "") or " ".join(
        p for p in (first, known.get("last_name", "")) if p
    )
    if not first and full and not ADDRESS.search(full):
        first = full.split()[0]
    if not first and not role:
        first = _first_from_address(local)
    return Found(
        email=email,
        sheet_row=number,
        domain="" if domain in PERSONAL_DOMAINS else domain,
        is_role_address=role,
        full_name=full[:200],
        first_name=first[:80].strip(",. ").capitalize()
        if first.islower()
        else first[:80].strip(",. "),
        job_title=known.get("job_title", "")[:200],
        company_name=known.get("company_name", "")[:200],
        website=website(known.get("website", "")),
        cells=dict(list(cells.items())[:20]),
    )


def _columns(row: list[str]) -> dict[int, str]:
    mapped: dict[int, str] = {}
    taken: set[str] = set()
    for index, cell in enumerate(row):
        words = set(re.sub(r"[^a-z0-9]+", " ", cell.lower()).split())
        if not words or any(w in NOT_A_WEBSITE for w in words):
            continue
        for name, keys in FIELDS:
            if name not in taken and words & set(keys):
                mapped[index] = name
                taken.add(name)
                break
    return mapped


def _valid(raw: str) -> str | None:
    try:
        return validate_email(raw.strip(".'"), check_deliverability=False).normalized.lower()
    except EmailNotValidError:
        return None


def _role(local: str) -> bool:
    head = re.split(r"[.+_-]", local.lower())[0]
    return head in ROLE_INBOXES or local.lower() in ROLE_INBOXES


def _first_from_address(local: str) -> str:
    """Only "jane.doe" or "jane_doe" says the name; "jdoe" or "dev" could be anything."""
    parts = re.split(r"[._]", local.split("+")[0])
    if len(parts) == 2 and all(p.isalpha() and len(p) >= 2 for p in parts):
        return parts[0].capitalize()
    return ""


def website(value: str) -> str:
    value = value.strip().strip("/")
    if not value or " " in value or "." not in value or "@" in value:
        return ""
    return value if value.startswith(("http://", "https://")) else f"https://{value}"


def _xlsx_rows(data: bytes) -> list[list[str]]:
    from openpyxl import load_workbook

    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:  # openpyxl raises a zoo of types for a bad file
        raise SheetError("This file could not be opened as an Excel workbook.") from exc
    rows: list[list[str]] = []
    try:
        for sheet in book.worksheets:
            for row in sheet.iter_rows(values_only=True):
                rows.append(["" if v is None else str(v) for v in row])
                if len(rows) > MAX_CONTACTS * 20:
                    break
    finally:
        book.close()
    return rows


def _csv_rows(data: bytes) -> list[list[str]]:
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("latin-1")
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    return [list(row) for row in csv.reader(io.StringIO(text), dialect)]
