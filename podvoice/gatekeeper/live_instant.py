"""One-use WebRTC answers for authenticated walls. No session or microphone at prepare time."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import secrets
import time
from collections.abc import Awaitable, Callable

Activate = Callable[[str], Awaitable[tuple[str, str]]]


def _fingerprint(room: str, owner: str, key: str, config: dict, offer: str) -> bytes:
    payload = json.dumps([room, owner, key, config, offer], sort_keys=True)
    return hashlib.sha256(payload.encode()).digest()


class LiveTickets:
    """Bounded to the running app. Only the matching wake can receive an SDP answer."""

    def __init__(self) -> None:
        self.pending: dict[str, tuple[float, bytes, str]] = {}
        self._recent: dict[tuple[str, str], float] = {}

    async def _create(self, key: str, config: dict, offer: str) -> tuple[str, float]:
        from .openai_live import prepare_live_sdk

        factory = await prepare_live_sdk()
        async with factory(api_key=key, max_retries=0, timeout=4.0) as client:
            response = await client.post(
                "/live/connections",
                cast_to=object,
                body={"session": config, "transport": {"type": "webrtc", "sdp": offer}},
            )
        transport = response["transport"]
        answer = transport["sdp"]
        if (
            not response["id"]
            or transport["type"] != "webrtc"
            or not answer.startswith("v=0")
            or len(answer.encode()) > 65536
        ):
            raise ValueError("invalid connection")
        return answer, float(response["expires_at"])

    async def prepare(self, room: str, owner: str, key: str, config: dict, offer: str) -> dict:
        if (
            not key
            or "input" in config
            or not re.fullmatch("[a-f0-9]{64}", owner)
            or not offer.startswith("v=0")
            or len(offer.encode()) > 65536
        ):
            raise ValueError("invalid preparation")
        now = time.monotonic()
        self._recent = {k: v for k, v in self._recent.items() if v > now}
        if (room, owner) in self._recent or len(self._recent) >= 16 or len(self.pending) >= 32:
            raise ValueError("busy")
        self._recent[room, owner] = now + 10
        async with asyncio.timeout(4.5):
            answer, expires = await self._create(key, config, offer)
        ttl = min(600, int(expires - time.time()) - 10)
        if ttl <= 0 or len(self.pending) >= 32:
            raise ValueError("expired or busy")
        token = secrets.token_urlsafe(32)
        self.pending[token] = (
            time.monotonic() + ttl,
            _fingerprint(room, owner, key, config, offer),
            answer,
        )
        asyncio.get_running_loop().call_later(ttl, self.pending.pop, token, None)
        return {"token": token, "ttl_s": ttl}

    def take(
        self, token: str, room: str, owner: str, key: str, config: dict, offer: str
    ) -> str | None:
        ticket = self.pending.get(token)
        if ticket is None or ticket[0] <= time.monotonic():
            return None
        if not secrets.compare_digest(ticket[1], _fingerprint(room, owner, key, config, offer)):
            return None
        return self.pending.pop(token)[2]
