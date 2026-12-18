"""The Freelancing overview's numbers."""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.core.deps import CurrentUser, Session
from app.freelancing import dashboard
from app.schemas.dashboard import Dashboard

router = APIRouter(prefix="/dashboard", tags=["freelancing: dashboard"])


@router.get("", response_model=Dashboard)
async def get_dashboard(
    user: CurrentUser, session: Session, days: int = Query(30, ge=1, le=366)
) -> Dashboard:
    """Postings by category, the top skills, bids and replies, and AI use, for the last ``days`` days."""
    return await dashboard.dashboard(session, user.id, days)
