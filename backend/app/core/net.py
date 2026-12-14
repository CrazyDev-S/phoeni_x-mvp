"""Which addresses the server may open on a user's behalf."""

from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit


async def refused(url: str) -> str:
    """Why this URL may not be fetched, or empty when it may.

    http(s) only, and a host that resolves to a public address: never loopback,
    private, link-local (the cloud metadata service) or reserved.
    """
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return "not an http(s) link"
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(
            parts.hostname, parts.port or (443 if parts.scheme == "https" else 80), type=socket.SOCK_STREAM
        )
    except socket.gaierror:
        return "the host does not resolve"
    for info in infos:
        address = ipaddress.ip_address(info[4][0])
        if not address.is_global or address.is_multicast:
            return "a private or local address"
    return ""
