"""The contact services, in the order the chain asks them.

Apollo first: it answers with work and personal emails, and a miss is free.
Prospeo and Bytemine next: work emails, charged only on a hit. Hunter last:
work emails only, from the smallest free plan. Adding a service is one module
here with a ``SERVICE``.
"""

from __future__ import annotations

from app.shared.email_finder.base import Service
from app.shared.email_finder.services import apollo, bytemine, hunter, prospeo

SERVICES: dict[str, Service] = {
    service.name: service
    for service in (apollo.SERVICE, prospeo.SERVICE, bytemine.SERVICE, hunter.SERVICE)
}
