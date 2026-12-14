"""The newest desktop build for each kind of installed app.

A release is trusted for its signature, not for who sent it: installed apps
check the same signature against the same key (``plugins.updater`` in
``tauri.conf.json``), so nothing is offered here that they would refuse.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import tempfile
from collections.abc import AsyncIterator
from dataclasses import asdict, dataclass
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

REPO = Path(__file__).resolve().parents[3]
APP_CONFIG = REPO / "apps" / "desktop" / "src-tauri" / "tauri.conf.json"
RELEASES_DIR = REPO / "backend" / "var" / "desktop"
MAX_BYTES = 400_000_000

# What the updater can install for each way the app was installed. The app names
# itself "{system}-{processor}-{bundle}".
BUNDLES = {"nsis": ".exe", "app": ".app.tar.gz", "appimage": ".AppImage", "deb": ".deb"}
TARGET = rf"^(windows|darwin|linux)-(x86_64|aarch64|i686)-({'|'.join(BUNDLES)})$"
VERSION = r"^\d+\.\d+\.\d+$"


class NotSigned(ValueError):
    """Not signed with this app's key, or altered since."""


class TooLarge(ValueError):
    """More than any build of the app could be."""


@dataclass(frozen=True)
class Signature:
    """A minisign signature, as ``tauri build`` leaves it beside each bundle."""

    text: str
    version: str
    file_name: str
    of_file: bytes


@dataclass(frozen=True)
class Release:
    version: str
    file_name: str
    signature: str


def _app_key() -> tuple[bytes, Ed25519PublicKey]:
    config = json.loads(APP_CONFIG.read_text())
    lines = base64.b64decode(config["plugins"]["updater"]["pubkey"]).decode().splitlines()
    raw = base64.b64decode(lines[1])
    return raw[2:10], Ed25519PublicKey.from_public_bytes(raw[10:])


def read_signature(text: str) -> Signature:
    """Check who signed, and for which version and file. The file itself comes later.

    A minisign signature is signed over again together with its comment, so all
    of this holds before a byte of the file has arrived.
    """
    key_id, key = _app_key()
    try:
        _, body, comment, seal = base64.b64decode(text, validate=True).decode().splitlines()
        raw = base64.b64decode(body, validate=True)
        comment = comment.removeprefix("trusted comment: ")
        if raw[:2] != b"ED" or raw[2:10] != key_id:
            raise NotSigned
        key.verify(base64.b64decode(seal, validate=True), raw[10:] + comment.encode())
        about = dict(part.split(":", 1) for part in comment.split("\t"))
        version, file_name = about["version"], about["file"]
    except (ValueError, KeyError, InvalidSignature) as error:
        raise NotSigned from error
    if not re.match(VERSION, version):
        raise NotSigned
    return Signature(text=text, version=version, file_name=file_name, of_file=raw[10:])


def newer(version: str, than: str) -> bool:
    return [int(n) for n in version.split(".")] > [int(n) for n in than.split(".")]


def latest(target: str) -> Release | None:
    try:
        return Release(**json.loads((RELEASES_DIR / target / "release.json").read_text()))
    except FileNotFoundError:
        return None


def release_file(target: str, version: str) -> Path:
    return RELEASES_DIR / target / version


async def publish(target: str, signature: Signature, chunks: AsyncIterator[bytes]) -> None:
    """Take the file in, check it, then offer it."""
    folder = RELEASES_DIR / target
    folder.mkdir(parents=True, exist_ok=True)
    digest = hashlib.blake2b()
    size = 0
    with tempfile.NamedTemporaryFile(prefix="upload-", dir=folder) as upload:
        async for chunk in chunks:
            size += len(chunk)
            if size > MAX_BYTES:
                raise TooLarge
            digest.update(chunk)
            upload.write(chunk)
        upload.flush()
        try:
            _app_key()[1].verify(signature.of_file, digest.digest())
        except InvalidSignature as error:
            raise NotSigned from error
        _offer(target, signature, Path(upload.name))


def _offer(target: str, signature: Signature, upload: Path) -> None:
    """Apps see the old release or the new one, never half of either."""
    folder = RELEASES_DIR / target
    file = release_file(target, signature.version)
    file.unlink(missing_ok=True)
    file.hardlink_to(upload)

    note = folder / "release.json.new"
    release = Release(signature.version, signature.file_name, signature.text)
    note.write_text(json.dumps(asdict(release)))
    note.replace(folder / "release.json")

    for old in folder.glob("[0-9]*"):
        if old != file:
            old.unlink()
