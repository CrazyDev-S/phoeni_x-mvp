"""Updates for the installed desktop app.

Each app asks the server it is pointed at, so a changed address needs no new
installer. Reading is open, as an app asks before anyone has signed in, and
publishing takes a signature made with the app's private key instead of an
account: ``npm run publish:desktop`` sends what was just built.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Header, HTTPException, Request, Response, status
from fastapi import Path as PathParam
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.services import desktop_releases as releases

router = APIRouter(prefix="/desktop/updates", tags=["desktop"])

Target = Annotated[str, PathParam(pattern=releases.TARGET)]
Version = Annotated[str, PathParam(pattern=releases.VERSION)]


class Update(BaseModel):
    """The three things Tauri's updater reads."""

    version: str
    url: str
    signature: str


@router.get("/{target}", response_model=Update, responses={204: {"description": "Nothing published yet"}})
async def latest_update(target: Target, request: Request) -> Update | Response:
    release = releases.latest(target)
    if release is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    url = request.url_for("download_update", target=target, version=release.version)
    return Update(version=release.version, url=str(url), signature=release.signature)


@router.get("/{target}/{version}")
async def download_update(target: Target, version: Version) -> FileResponse:
    release = releases.latest(target)
    if release is None or release.version != version:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "This version has been replaced by a newer one.")
    return FileResponse(
        releases.release_file(target, version),
        media_type="application/octet-stream",
        filename=release.file_name,
    )


@router.post("/{target}", status_code=status.HTTP_201_CREATED)
async def publish_update(
    target: Target, request: Request, x_signature: Annotated[str, Header()]
) -> dict[str, str]:
    """The bundle is the request's body, and its ``.sig`` file the ``X-Signature`` header."""
    refused = HTTPException(status.HTTP_403_FORBIDDEN, "This file is not signed with the app's key.")
    try:
        signature = releases.read_signature(x_signature)
    except releases.NotSigned as error:
        raise refused from error

    kind = releases.BUNDLES[target.rsplit("-", 1)[1]]
    if not signature.file_name.endswith(kind):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, f"{signature.file_name} is not an update for {target}."
        )
    current = releases.latest(target)
    if current and not releases.newer(signature.version, current.version):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Version {current.version} is already out. Build one with a higher number.",
        )
    try:
        await releases.publish(target, signature, request.stream())
    except releases.NotSigned as error:
        raise refused from error
    except releases.TooLarge as error:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "This file is too large.") from error
    return {"version": signature.version}
