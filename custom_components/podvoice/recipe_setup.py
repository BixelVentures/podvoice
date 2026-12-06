"""The iPhone shortcut's setup page: one scan on the wall, then copy buttons on the iPhone.

Opskrifter → + → Fra iPhone → »Brug genvej i stedet« shows a QR code. It opens this page on the iPhone
(``/api/podvoice/recipe_setup/<token>``): »Tilføj genvej« (the panel's own copy of the signed shortcut file),
»Kopiér adresse« and »Kopiér kode«, so nobody types the address or the 32-character upload code when the shortcut's
import questions come up. The wall itself never shows the address or the code.

The token is minted only by ``podvoice/recipe_setup_link``, a websocket command for a Home Assistant administrator
(the upload code is for administrators only, as podvoice.recipe_uploads gives it). It is random
(``secrets.token_urlsafe(24)``), lives in memory for ten minutes, and at most ``MAX_TOKENS`` are kept (an expired one
a little longer, so the page can say it expired). The page needs no Home Assistant login: it answers only a live
token, with the same address and upload code podvoice.recipe_uploads reads (recipes_bridge.read_uploads) at the
moment the page is opened. Neither a token, the address nor the code is ever logged.
"""

from __future__ import annotations

import hmac
import html
import re
import secrets
import time
from typing import Any
from urllib.parse import urlsplit

import voluptuous as vol
from aiohttp import web
from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant, callback

from .panel_ws import panel_health
from .recipes_bridge import read_uploads

DOMAIN = "podvoice"
PATH = "/api/podvoice/recipe_setup"
TTL_S = 600
MAX_TOKENS = 5
# How long an expired token is still known (the page says »udløbet« rather than nothing).
REMEMBER_S = 6 * 3600
# The panel's static files (panel.URL_BASE) under its bundle digest, and the shortcut file it serves
# (podview/vite.panel.config.ts copies it; RecipeAdd.tsx's SHORTCUT_ASSET).
STATIC_BASE = "/podvoice_static/frontend"
SHORTCUT_ASSET = "assets/opskrifter-til-podview.shortcut"
_TOKEN = re.compile(r"[A-Za-z0-9_-]{16,64}")
_KEY = "podvoice_recipe_setup"
_REGISTERED_KEY = "podvoice_recipe_setup_registered"

HEADERS = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
}

TITLE = "Genvej til Opskrifter"
EXPIRED = "Linket er udløbet. Scan koden på væggen igen."
UNAVAILABLE = "PodVoice svarer ikke lige nu. Prøv igen om et øjeblik."
CODE_NOT_SET = "Uploadkoden er ikke sat i PodVoice."
LEAD = (
    "Så kan I sende opskrifter fra iPhonen til PodView. Det skal kun gøres én gang på hver iPhone."
)
STEP_ADD = "Tryk her, og tilføj genvejen."
STEP_ADDRESS = "Når iPhonen spørger om adressen: Kopiér den her, og sæt den ind."
STEP_CODE = "Når iPhonen spørger om koden: Kopiér den her, og sæt den ind."
FOOTER = "Siden virker i 10 minutter."


def monotonic() -> float:
    """Module-level clock, so tests can move time."""
    return time.monotonic()


class SetupTokens:
    """The few live setup links, in memory only (a Home Assistant restart forgets them)."""

    def __init__(self) -> None:
        self._tokens: dict[str, float] = {}

    def mint(self) -> str:
        now = monotonic()
        tokens = {token: at for token, at in self._tokens.items() if at + REMEMBER_S > now}
        # The oldest live links give way first (the dict keeps minting order), then the oldest expired ones.
        live = [token for token, at in tokens.items() if at > now]
        for token in live[: max(0, len(live) - MAX_TOKENS + 1)]:
            tokens.pop(token)
        for token in list(tokens)[: max(0, len(tokens) - 2 * MAX_TOKENS + 1)]:
            tokens.pop(token)
        token = secrets.token_urlsafe(24)
        tokens[token] = now + TTL_S
        self._tokens = tokens
        return token

    def state(self, token: str) -> str:
        """``live``, ``expired`` or ``unknown``; compared in constant time."""
        if not _TOKEN.fullmatch(token):
            return "unknown"
        found = None
        for known, expires in list(self._tokens.items()):
            if hmac.compare_digest(known.encode(), token.encode()):
                found = expires
        if found is None:
            return "unknown"
        return "live" if found > monotonic() else "expired"

    def live_count(self) -> int:
        now = monotonic()
        return sum(1 for expires in self._tokens.values() if expires > now)


def setup_tokens(hass: HomeAssistant) -> SetupTokens:
    tokens = hass.data.get(_KEY)
    if tokens is None:
        tokens = hass.data[_KEY] = SetupTokens()
    return tokens


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): "podvoice/recipe_setup_link"})
@callback
def ws_recipe_setup_link(hass: HomeAssistant, connection: Any, msg: dict) -> None:
    """A new setup link for the wall's QR code (administrators only); the path and how long it lives."""
    token = setup_tokens(hass).mint()
    connection.send_result(msg["id"], {"path": f"{PATH}/{token}", "expires_in": TTL_S})


def _host(address: str | None, request: web.Request) -> str:
    """The address as the wall showed it: the shortcut's host, else the host the iPhone reached this page on."""
    if address:
        host = urlsplit(address).netloc
        if host:
            return host
    return request.host


_STYLE = """
:root{color-scheme:light;--ink:#1c1b19;--ink2:#55524c;--ink3:#86827a;--line:rgba(28,27,25,.1);
--bg:#f6f4f0;--card:#fff;--accent:#1c1b19;--ok:#1f7a3f}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.45 -apple-system,BlinkMacSystemFont,"SF Pro Text",
system-ui,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:480px;margin:0 auto;padding:32px 16px 48px}
h1{font-size:28px;line-height:1.2;margin:0 0 8px;font-weight:700;letter-spacing:-.01em}
p{margin:0}
.lead{color:var(--ink2);margin-bottom:24px}
ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:16px}
li{background:var(--card);border-radius:20px;padding:20px;display:flex;flex-direction:column;gap:12px;
box-shadow:0 1px 2px rgba(0,0,0,.04)}
.n{font-weight:600;color:var(--ink3)}
.btn{display:flex;align-items:center;justify-content:center;width:100%;height:56px;border-radius:16px;border:0;
font:inherit;font-weight:600;text-decoration:none;cursor:pointer;-webkit-tap-highlight-color:transparent}
.primary{background:var(--accent);color:#fff}
.secondary{background:rgba(28,27,25,.07);color:var(--ink)}
.btn:active{opacity:.7}
.done{color:var(--ok);font-size:15px;font-weight:600;min-height:22px}
.fallback{display:none;flex-direction:column;gap:6px}
.fallback.on{display:flex}
.fallback span{font-size:15px;color:var(--ink2)}
.fallback input{width:100%;font:16px/1.4 ui-monospace,"SF Mono",Menlo,monospace;padding:12px;border-radius:12px;
border:1px solid var(--line);background:var(--bg);color:var(--ink)}
.foot{margin-top:24px;color:var(--ink3);font-size:15px;text-align:center}
"""

_SCRIPT = """
document.querySelectorAll('[data-copy]').forEach(function (button) {
  var row = button.closest('li');
  var done = row.querySelector('.done');
  var fallback = row.querySelector('.fallback');
  var value = button.getAttribute('data-copy');
  function copied() {
    done.textContent = 'Kopieret';
    fallback.classList.remove('on');
  }
  function failed() {
    done.textContent = '';
    fallback.classList.add('on');
    var field = fallback.querySelector('input');
    field.focus();
    field.setSelectionRange(0, field.value.length);
  }
  function legacy() {
    var field = document.createElement('textarea');
    field.value = value;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    field.setSelectionRange(0, value.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
    document.body.removeChild(field);
    return ok;
  }
  button.addEventListener('click', function () {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(value).then(copied, function () { legacy() ? copied() : failed(); });
    } else if (legacy()) {
      copied();
    } else {
      failed();
    }
  });
});
"""


def _page(nonce: str, body: str) -> str:
    return (
        '<!doctype html><html lang="da"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="no-referrer">'
        f'<title>{TITLE}</title><style nonce="{nonce}">{_STYLE}</style></head>'
        f"<body><main>{body}</main></body></html>"
    )


def _copy_row(number: int, text: str, label: str, value: str, name: str) -> str:
    safe = html.escape(value, quote=True)
    return (
        f'<li><p><span class="n">{number}.</span> {html.escape(text)}</p>'
        f'<button type="button" class="btn secondary" data-copy="{safe}" data-copies="{name}">'
        f"{html.escape(label)}</button>"
        '<p class="done" role="status" aria-live="polite"></p>'
        '<label class="fallback"><span>Tryk og hold på teksten, og vælg Kopiér.</span>'
        f'<input type="text" readonly value="{safe}"></label></li>'
    )


def setup_page(nonce: str, *, shortcut_url: str, address: str, code: str) -> str:
    steps = (
        f'<li><p><span class="n">1.</span> {html.escape(STEP_ADD)}</p>'
        f'<a class="btn primary" href="{html.escape(shortcut_url, quote=True)}" data-shortcut="">'
        "Tilføj genvej</a></li>"
        + _copy_row(2, STEP_ADDRESS, "Kopiér adresse", address, "address")
        + _copy_row(3, STEP_CODE, "Kopiér kode", code, "code")
    )
    body = (
        f'<h1>{TITLE}</h1><p class="lead">{html.escape(LEAD)}</p><ol>{steps}</ol>'
        f'<p class="foot">{html.escape(FOOTER)}</p>'
        f'<script nonce="{nonce}">{_SCRIPT}</script>'
    )
    return _page(nonce, body)


def message_page(nonce: str, text: str) -> str:
    return _page(nonce, f'<h1>{TITLE}</h1><p class="lead" data-message="">{html.escape(text)}</p>')


def _respond(nonce: str, text: str, status: int) -> web.Response:
    csp = (
        f"default-src 'none'; style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'; "
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
    return web.Response(
        text=text,
        status=status,
        content_type="text/html",
        charset="utf-8",
        headers={**HEADERS, "Content-Security-Policy": csp},
    )


class RecipeSetupView(HomeAssistantView):
    """The setup page; no login, a live token only."""

    url = PATH + "/{token}"
    name = "api:podvoice:recipe_setup"
    requires_auth = False

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    async def get(self, request: web.Request, token: str) -> web.Response:
        nonce = secrets.token_urlsafe(16)
        state = setup_tokens(self.hass).state(token)
        if state != "live":
            return _respond(nonce, message_page(nonce, EXPIRED), 410 if state == "expired" else 404)
        digest = panel_health(self.hass).expected_bundle
        result = await read_uploads(self.hass, admin=True)
        shortcut = result.get("shortcut") if result.get("ok") else None
        if not digest or not isinstance(shortcut, dict):
            return _respond(nonce, message_page(nonce, UNAVAILABLE), 503)
        code = shortcut.get("uploadCode")
        if not isinstance(code, str) or not code:
            return _respond(nonce, message_page(nonce, CODE_NOT_SET), 503)
        page = setup_page(
            nonce,
            shortcut_url=f"{STATIC_BASE}/{digest}/{SHORTCUT_ASSET}",
            address=_host(shortcut.get("address"), request),
            code=code,
        )
        return _respond(nonce, page, 200)


async def async_setup_services(hass: HomeAssistant, entry: Any) -> list[str]:
    """Register the websocket command and the page once per HA run (both outlive an entry reload)."""
    if not hass.data.get(_REGISTERED_KEY):
        hass.data[_REGISTERED_KEY] = True
        websocket_api.async_register_command(hass, ws_recipe_setup_link)
        if hass.http is not None:
            hass.http.register_view(RecipeSetupView(hass))
    return []
