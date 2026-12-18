"""The email finder: a person's email, and the user's keys for the contact services.

The watch card asks ``/find`` for a person the client finder found; Settings
lists the services and takes a free key for each. See ``shared.email_finder``.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import delete, select

from app.core.deps import CurrentUser, Session
from app.core.timezone import utc_now
from app.models.contact import EmailServiceKey
from app.schemas.email_finder import EmailServiceKeyIn, EmailServiceOut, FindIn, FindOut, FoundEmail
from app.shared.email_finder.base import Service
from app.shared.email_finder.chain import NoKeys, NotAPerson, find_emails, seal_key
from app.shared.email_finder.services import SERVICES

router = APIRouter(prefix="/email-finder", tags=["email finder"])


@router.post("/find", response_model=FindOut)
async def find(body: FindIn, user: CurrentUser, session: Session) -> FindOut:
    """A person's email: the team's record, our own finder, then the user's services in turn."""
    try:
        result = await find_emails(session, user.id, body.linkedin_url, body.name, body.domain)
    except NoKeys as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Add a free key in Settings → Email finder to find emails.",
        ) from exc
    except NotAPerson as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="That isn't a LinkedIn person's profile.",
        ) from exc
    return FindOut(emails=[FoundEmail(**item) for item in result.emails], note=result.note)


@router.get("/services", response_model=list[EmailServiceOut])
async def list_services(user: CurrentUser, session: Session) -> list[EmailServiceOut]:
    keys = {
        key.service: key
        for key in await session.scalars(
            select(EmailServiceKey).where(EmailServiceKey.user_id == user.id)
        )
    }
    return [_out(service, keys.get(name)) for name, service in SERVICES.items()]


@router.put("/services/{name}", response_model=EmailServiceOut)
async def put_key(
    name: str, body: EmailServiceKeyIn, user: CurrentUser, session: Session
) -> EmailServiceOut:
    service = _service(name)
    key = await session.scalar(
        select(EmailServiceKey).where(
            EmailServiceKey.user_id == user.id, EmailServiceKey.service == name
        )
    )
    if key is None:
        key = EmailServiceKey(user_id=user.id, service=name)
        session.add(key)
    for field, value in seal_key(body.api_key.strip(), user_id=user.id, service=name).items():
        setattr(key, field, value)
    key.out_until = None
    key.last_error = None
    await session.flush()
    return _out(service, key)


@router.delete("/services/{name}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_key(name: str, user: CurrentUser, session: Session) -> None:
    _service(name)
    await session.execute(
        delete(EmailServiceKey).where(
            EmailServiceKey.user_id == user.id, EmailServiceKey.service == name
        )
    )


def _service(name: str) -> Service:
    service = SERVICES.get(name)
    if service is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such email service")
    return service


def _out(service: Service, key: EmailServiceKey | None) -> EmailServiceOut:
    shown = {
        "name": service.name,
        "label": service.label,
        "finds": service.finds,
        "key_url": service.key_url,
    }
    if key is None:
        return EmailServiceOut(**shown, status="none")
    masked = f"…{key.key_last4}"
    if key.last_error:
        return EmailServiceOut(**shown, status="refused", masked_key=masked, detail=key.last_error)
    if key.out_until and key.out_until > utc_now():
        return EmailServiceOut(
            **shown,
            status="out",
            masked_key=masked,
            detail="Out of free credits; tried again tomorrow.",
        )
    return EmailServiceOut(**shown, status="ready", masked_key=masked)
