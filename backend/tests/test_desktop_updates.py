"""Only a file signed with the app's key is ever offered to installed apps."""

from __future__ import annotations

import base64
import hashlib
import json

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import desktop
from app.services import desktop_releases

WINDOWS = "/desktop/updates/windows-x86_64-nsis"
KEY = Ed25519PrivateKey.generate()


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def sign(file: bytes, version: str, key: Ed25519PrivateKey = KEY, name: str = "PhoeniX-setup.exe") -> dict:
    """What `tauri build` writes to the .sig file."""
    body = key.sign(hashlib.blake2b(file).digest())
    comment = f"timestamp:1\tfile:{name}\tversion:{version}"
    lines = ["untrusted comment: x", b64(b"ED" + b"8bytesid" + body)]
    lines += [f"trusted comment: {comment}", b64(key.sign(body + comment.encode()))]
    return {"X-Signature": b64("\n".join(lines).encode())}


@pytest.fixture
def client(tmp_path, monkeypatch) -> TestClient:
    public = KEY.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    pubkey = b64(f"untrusted comment: x\n{b64(b'Ed' + b'8bytesid' + public)}\n".encode())
    config = tmp_path / "tauri.conf.json"
    config.write_text(json.dumps({"plugins": {"updater": {"pubkey": pubkey}}}))
    monkeypatch.setattr(desktop_releases, "APP_CONFIG", config)
    monkeypatch.setattr(desktop_releases, "RELEASES_DIR", tmp_path / "releases")
    app = FastAPI()
    app.include_router(desktop.router)
    return TestClient(app)


def test_the_newest_signed_build_is_offered(client):
    assert client.get(WINDOWS).status_code == 204

    for version, file in (("0.9.0", b"nine"), ("0.10.0", b"ten")):
        assert client.post(WINDOWS, content=file, headers=sign(file, version)).status_code == 201

    offer = client.get(WINDOWS).json()
    assert offer["version"] == "0.10.0"
    assert client.get(offer["url"]).content == b"ten"
    assert client.get(f"{WINDOWS}/0.9.0").status_code == 404
    # Other kinds of installation hear nothing.
    assert client.get("/desktop/updates/linux-x86_64-deb").status_code == 204


def test_anything_else_is_refused(client):
    client.post(WINDOWS, content=b"good", headers=sign(b"good", "0.3.0"))
    stranger = Ed25519PrivateKey.generate()
    refusals = [
        (b"bad", sign(b"bad", "0.4.0", stranger), 403),
        (b"altered", sign(b"original", "0.4.0"), 403),
        (b"good", {"X-Signature": "nonsense"}, 403),
        (b"good", sign(b"good", "0.3.0"), 409),
        (b"older", sign(b"older", "0.2.9"), 409),
        (b"deb", sign(b"deb", "0.4.0", name="PhoeniX.deb"), 422),
    ]
    for file, headers, expected in refusals:
        assert client.post(WINDOWS, content=file, headers=headers).status_code == expected
    assert client.get(WINDOWS).json()["version"] == "0.3.0"
    # Nothing refused is left on the disk.
    kept = sorted(p.name for p in (desktop_releases.RELEASES_DIR / "windows-x86_64-nsis").iterdir())
    assert kept == ["0.3.0", "release.json"]
