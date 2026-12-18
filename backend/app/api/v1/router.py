"""Aggregate router for API v1.

The URL space mirrors the product's shape:

    /api/v1/auth, /settings, /generations   account and platform
    /api/v1/remote/...                       the Remote category (resumes, tailoring,
                                             applications, auto apply, outreach, the browser extension)
    /api/v1/freelancing/...                  the Freelancing category (the shared
                                             Upwork job list the extension fills,
                                             client watch and team alerts, focus,
                                             proposals, tracking)
    /api/v1/shared/...                       tools both categories use (calendar,
                                             job maintenance, interview assist, email finder,
                                             email: mailboxes and the outbox)

Each category is its own package under ``app/api/v1``; a new endpoint goes in
the package of the category it belongs to, and the prefix is added here once.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import auth, generations, settings
from app.api.v1.freelancing import (
    dashboard,
    jobs,
    profile,
    profile_versions,
    proposals,
    tracking,
    watch,
)
from app.api.v1.remote import (
    applications,
    auto_apply,
    exports,
    extension,
    extension_package,
    outreach,
    resumes,
    tailored_resumes,
    tailoring,
)
from app.api.v1.shared import email, email_finder, interview, maintenance, meetings

api_router = APIRouter(prefix="/api/v1")

for module in (auth, settings, generations):
    api_router.include_router(module.router)

remote_router = APIRouter(prefix="/remote")
for module in (
    resumes,
    tailored_resumes,
    tailoring,
    exports,
    applications,
    auto_apply,
    outreach,
    extension,
    extension_package,
):
    remote_router.include_router(module.router)

freelancing_router = APIRouter(prefix="/freelancing")
for module in (dashboard, jobs, profile, profile_versions, proposals, tracking, watch):
    freelancing_router.include_router(module.router)

shared_router = APIRouter(prefix="/shared")
for module in (meetings, maintenance, interview, email_finder, email):
    shared_router.include_router(module.router)

for category in (remote_router, freelancing_router, shared_router):
    api_router.include_router(category)
