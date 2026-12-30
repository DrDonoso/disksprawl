"""Compare the running image with DiskSprawl's latest stable GitHub release."""

import asyncio
import json
import logging
import re
from contextlib import closing
from datetime import date
from http.client import HTTPException, HTTPSConnection
from time import monotonic

from .schemas import VersionStatusOut

log = logging.getLogger(__name__)
MAX_RELEASE_BYTES = 256 * 1024


def _calver(tag: str) -> tuple[date, int]:
    match = re.fullmatch(r"v?([0-9]{8})(?:\.([0-9]+))?", tag)
    if not match:
        raise ValueError("Invalid release tag")
    # The first image of a day has no suffix; the next one ends in .02.
    revision = int(match[2] or "1")
    if revision < 1:
        raise ValueError("Invalid release revision")
    return date.fromisoformat(match[1]), revision


def _latest_tag() -> str:
    # A fixed public URL, no redirects and no information about this installation.
    with closing(HTTPSConnection("api.github.com", timeout=4)) as github:
        github.request(
            "GET",
            "/repos/DrDonoso/disksprawl/releases/latest",
            headers={"User-Agent": "DiskSprawl", "Accept": "application/vnd.github+json"},
        )
        with github.getresponse() as response:
            if response.status != 200:
                raise HTTPException(f"GitHub returned HTTP {response.status}")
            body = response.read(MAX_RELEASE_BYTES + 1)
    if len(body) > MAX_RELEASE_BYTES:
        raise ValueError("Release too large")
    release = json.loads(body)
    tag = release.get("tag_name") if isinstance(release, dict) else None
    if not isinstance(tag, str):
        raise ValueError("Missing release tag")
    return tag


class ReleaseChecker:
    """Share a single lookup across all visitors without blocking other API requests."""

    def __init__(self, version: str) -> None:
        self.version = version
        self._lock = asyncio.Lock()
        self._cached: VersionStatusOut | None = None
        self._expires = 0.0

    async def status(self) -> VersionStatusOut:
        if self.version in ("development", "ci"):
            return VersionStatusOut(version=self.version, status="local")
        async with self._lock:
            if self._cached is not None and monotonic() < self._expires:
                return self._cached
            try:
                installed = _calver(self.version)
                latest = await asyncio.to_thread(_latest_tag)
                newer = _calver(latest) > installed
            except (OSError, HTTPException, ValueError, RecursionError) as error:
                log.warning("Could not check the latest DiskSprawl release (%s)", type(error).__name__)
                self._cached = VersionStatusOut(version=self.version, status="unknown")
                self._expires = monotonic() + 5 * 60
            else:
                self._cached = VersionStatusOut(
                    version=self.version, status="available" if newer else "current", latest=latest
                )
                self._expires = monotonic() + 60 * 60
            return self._cached
