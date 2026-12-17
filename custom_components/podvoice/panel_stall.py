"""The wall's flight recorder: a stalled or died PodView page tells HA what it was doing.

The panel runs a small Web Worker (podview/src/panel/stall-worker.ts) that the page feeds a breadcrumb every second.
When the page's main thread stops feeding it for 5 s, the worker posts here on its own: the stall, how long the page
had been silent, and the last breadcrumb (screen, last tap, DOM size, HA link). When the page comes back it posts the
stall's length. A page that was killed (no clean exit) reports its last breadcrumb on the next load. Each report is
one WARNING line in HA's log and the last ones stand on »PodView væg online« (last_stall), so a freeze on the iPad is
evidence instead of a guess. The body is small, validated and carries no entity data or user details.
"""

from __future__ import annotations

import json
import logging
import secrets
import time

from aiohttp import web
from homeassistant.components.http import KEY_HASS, HomeAssistantView
from homeassistant.core import HomeAssistant

from . import panel_ws
from .panel_faults import store_batch
from .panel_stall_report import clean_report

_LOGGER = logging.getLogger(f"{__package__}.panel")
_MAX_BODY = 4096
_MIN_GAP_S = 5.0


class PanelStallView(HomeAssistantView):
    """POST from the wall's worker (or the next load): signed in like every panel call."""

    url = "/api/podvoice/panel_stall"
    name = "api:podvoice:panel_stall"
    requires_auth = True

    def __init__(self) -> None:
        self._last = 0.0

    async def post(self, request: web.Request) -> web.Response:
        hass: HomeAssistant = request.app[KEY_HASS]
        body = await request.content.read(_MAX_BODY + 1)
        if len(body) > _MAX_BODY:
            return web.json_response({"logged": False}, status=413)
        try:
            report = clean_report(json.loads(body))
        except ValueError:
            report = None
        if report is None:
            return web.json_response({"logged": False}, status=400)
        now = time.monotonic()
        if report["kind"] == "stall" and now - self._last < _MIN_GAP_S:
            return web.json_response({"logged": False, "throttled": True})
        self._last = now
        # Old builds could send labels here. Do not keep them in the log, the sensor or the issue pool.
        crumb = report.get("crumb", {})
        crumb.pop("tap", None)
        panel_ws.panel_health(hass).stall(report)
        if report["kind"] in {"stall", "recovered"} and crumb.get("bundle"):
            # The worker, not the frozen main thread, can tell us. An unclean close is not a freeze.
            row = {
                "screen": "rest" if crumb.get("rest") else crumb.get("screen", "other"),
                "action": "page",
                "code": report["kind"],
                "count": 1,
                "max_ms": min(3600000, report.get("stalledMs", report.get("gapMs", 0))),
            }
            await store_batch(
                hass,
                {
                    "batch": secrets.token_hex(16),
                    "at": int(time.time()),
                    "bundle": crumb["bundle"],
                    "rows": [row],
                },
            )
        # A stall is a hang on the wall: a warning. A recovery or a session that ended without a clean exit (a closed
        # browser tab looks the same as a killed app) is context: info, and on the sensor's history either way.
        level = logging.WARNING if report["kind"] == "stall" else logging.INFO
        _LOGGER.log(
            level, "PodView wall %s: %s", report["kind"], json.dumps(report, ensure_ascii=False)
        )
        return web.json_response({"logged": True})


def register_panel_stall(hass: HomeAssistant) -> None:
    hass.http.register_view(PanelStallView())
