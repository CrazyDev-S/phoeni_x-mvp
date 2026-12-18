"""The email finder's API: see ``shared.email_finder``."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class FoundEmail(BaseModel):
    address: str
    kind: Literal["work", "personal"]
    # "verified": a page published it as theirs, or a contact service verified it.
    # "likely": the company's known address pattern makes it; nothing could check it.
    status: Literal["verified", "likely"] = "verified"
    # Who found it: "Published on acme.com", "Pattern of 3", "Apollo".
    service: str
    found_at: datetime


class FindIn(BaseModel):
    """A LinkedIn person (for the contact services), their name and company domain (for our own finder), or both."""

    linkedin_url: str | None = Field(default=None, min_length=10, max_length=500)
    name: str = Field(default="", max_length=200)
    domain: str = Field(default="", max_length=253)

    @model_validator(mode="after")
    def _something_to_go_by(self) -> FindIn:
        if not self.linkedin_url and not (self.name.strip() and self.domain.strip()):
            raise ValueError("Give a LinkedIn profile, or a name and a company domain.")
        return self


class FindOut(BaseModel):
    emails: list[FoundEmail]
    # Why there are none ("No verified email at Apollo and Hunter."); empty when there are.
    note: str = ""


class EmailServiceOut(BaseModel):
    name: str
    label: str
    finds: str
    key_url: str
    # "none" until a key is saved; "out" while its free credits are spent; "refused" until a new key.
    status: Literal["none", "ready", "out", "refused"]
    masked_key: str = ""
    detail: str = ""


class EmailServiceKeyIn(BaseModel):
    api_key: str = Field(min_length=8, max_length=400)
