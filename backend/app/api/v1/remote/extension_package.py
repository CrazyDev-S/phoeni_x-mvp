"""The packaged browser extension, for the portal's download button.

Served from here rather than by the website, so the desktop app offers it too.
Nothing is committed: it is whatever ``npm run zip:ext`` last built. Both routes
are open, as a browser's download carries no token.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, status
from fastapi.responses import FileResponse
from pydantic import BaseModel

router = APIRouter(prefix="/extension/package", tags=["extension"])

# Where WXT leaves its build output.
OUTPUT_DIR = Path(__file__).resolve().parents[5] / "apps" / "extension" / ".output"


class PackageStatus(BaseModel):
    available: bool
    bytes: int | None = None
    built_at: datetime | None = None
    # Where it looked when it found nothing, so "unavailable" is diagnosable.
    searched: str | None = None


def newest_package() -> Path | None:
    zips = [p for p in OUTPUT_DIR.glob("*.zip") if "sources" not in p.name]
    return max(zips, key=lambda p: p.stat().st_mtime, default=None)


@router.get("", response_model=PackageStatus)
async def extension_package() -> PackageStatus:
    package = newest_package()
    if package is None:
        return PackageStatus(available=False, searched=str(OUTPUT_DIR))
    info = package.stat()
    return PackageStatus(
        available=True, bytes=info.st_size, built_at=datetime.fromtimestamp(info.st_mtime, UTC)
    )


@router.get("/download")
async def download_extension_package() -> FileResponse:
    package = newest_package()
    if package is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "The extension has not been packaged yet. Run `npm run zip:ext` from the repository root.",
        )
    return FileResponse(
        package,
        media_type="application/zip",
        filename=package.name,
        headers={"Cache-Control": "no-store"},
    )
