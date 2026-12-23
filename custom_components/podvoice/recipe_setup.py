"""The iPhone's way into Opskrifter: one scan on the wall, then two buttons on the iPhone.

Opskrifter → + → »Opsæt iPhone« shows a QR code. It opens this page on the iPhone
(``/api/podvoice/g/<token>``), which shows one button at a time: »Hent genvejen« (the signed shortcut »Gem i
PodView« of this build, which holds no address and no code) and »Forbind«
(``shortcuts://x-callback-url/run-shortcut``): the shortcut then asks this Home Assistant for the address and the
upload code itself and keeps them on the iPhone. Nobody copies or types anything, and neither the page nor the wall
ever shows the address or the code.

The token is minted only by ``podvoice/recipe_setup_link``, a websocket command for a Home Assistant administrator
(the upload code is for administrators only, as podvoice.recipe_uploads gives it). It is random, lives in memory for
ten minutes, and at most ``MAX_TOKENS`` are kept (an expired one a little longer, so the page can say it expired).
Each iPhone that opens it gets a visit of its own; the first one that connects closes the token to new iPhones, while
those already on the page can still finish. The pages need no Home Assistant login: they answer only a live token and
its visits. Neither a token, a visit, a phone's name, the address nor the code is ever logged.
"""

from __future__ import annotations

import html
import json
import re
import secrets
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import voluptuous as vol
from aiohttp import web
from homeassistant.components import websocket_api
from homeassistant.components.http import HomeAssistantView
from homeassistant.core import HomeAssistant, callback

from .panel_ws import panel_health
from .recipe_phones import phone_name, recipe_phones
from .recipes_bridge import SHORTCUT_KEY, SUBMISSIONS_PATH, read_uploads

DOMAIN = "podvoice"
# Short on purpose: fewer characters make a QR code with larger modules, read from farther away.
PATH = "/api/podvoice/g"
TTL_S = 600
MAX_TOKENS = 5
MAX_VISITS = 10
# A phone may ask again when iOS stopped the shortcut half-way (a »Tillad ikke« by mistake).
MAX_CONNECTS = 3
# How long an expired token is still known (the page says »udløbet« rather than nothing).
REMEMBER_S = 6 * 3600
# The shortcut's name on the iPhone: Genveje takes it from the file's name, and »Forbind« starts it by that name.
SHORTCUT_NAME = "Gem i PodView"
# podvoice/shortcuts/gem-i-podview.plist signed by scripts/build-recipe-shortcut.sh, in the panel's bundle. A signed
# shortcut is an Apple Encrypted Archive; anything else is not offered (an iPhone refuses an unsigned one).
SHORTCUT_FILE = Path(__file__).parent / "frontend/assets/gem-i-podview.shortcut"
SIGNED = b"AEA1"
# The panel's static files (panel.URL_BASE) under its bundle digest: only PodView's own typeface.
STATIC_BASE = "/podvoice_static/frontend"
FONT_ASSET = "assets/fonts/schibsted-grotesk-latin-wght-normal.woff2"
_TOKEN = re.compile(r"[A-Za-z0-9_-]{16,64}")
_KEY = "podvoice_recipe_setup"
_REGISTERED_KEY = "podvoice_recipe_setup_registered"
_MAX_BODY = 2048

HEADERS = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
}

EXPIRED = "Koden er udløbet. Scan den på væggen igen."
UNAVAILABLE = "PodVoice svarer ikke lige nu. Prøv igen om et øjeblik."
CODE_NOT_SET = "Uploadkoden er ikke sat i PodVoice."
NOT_READY = "Genvejen er ikke klar endnu."
CONNECTED = "Klar"


def signed_shortcut() -> bytes | None:
    try:
        data = SHORTCUT_FILE.read_bytes()
    except OSError:
        return None
    return data if data.startswith(SIGNED) else None


def monotonic() -> float:
    """Module-level clock, so tests can move time."""
    return time.monotonic()


class SetupTokens:
    """The few live setup links and the iPhones on them, in memory only (a restart forgets them)."""

    def __init__(self) -> None:
        self._tokens: dict[str, dict[str, Any]] = {}

    def mint(self) -> str:
        now = monotonic()
        tokens = {
            token: link for token, link in self._tokens.items() if link["at"] + REMEMBER_S > now
        }
        # The oldest live links give way first (the dict keeps minting order), then the oldest expired ones.
        live = [token for token, link in tokens.items() if link["at"] > now]
        for token in live[: max(0, len(live) - MAX_TOKENS + 1)]:
            tokens.pop(token)
        for token in list(tokens)[: max(0, len(tokens) - 2 * MAX_TOKENS + 1)]:
            tokens.pop(token)
        token = secrets.token_urlsafe(16)
        # `visits`: how often each iPhone on this link has asked for the code.
        tokens[token] = {"at": now + TTL_S, "closed": False, "visits": {}}
        self._tokens = tokens
        return token

    def _link(self, token: str) -> dict[str, Any] | None:
        # 128 random bits looked up in a dict: nothing to learn from its timing.
        return self._tokens.get(token) if _TOKEN.fullmatch(token) else None

    def state(self, token: str) -> str:
        """``live``, ``expired`` (or used) or ``unknown``."""
        link = self._link(token)
        if link is None:
            return "unknown"
        return "live" if link["at"] > monotonic() and not link["closed"] else "expired"

    def visit(self, token: str) -> str | None:
        """A visit for an iPhone that has just scanned the code, or None."""
        link = self._link(token)
        if link is None or self.state(token) != "live" or len(link["visits"]) >= MAX_VISITS:
            return None
        visit = secrets.token_urlsafe(16)
        link["visits"][visit] = 0
        return visit

    def visit_state(self, token: str, visit: str) -> str:
        """``open``, ``connected`` or ``expired``."""
        link = self._link(token)
        if link is None or visit not in link["visits"]:
            return "expired"
        if link["visits"][visit]:
            return "connected"
        return "open" if link["at"] > monotonic() else "expired"

    def may_connect(self, token: str, visit: str) -> bool:
        link = self._link(token)
        if link is None or link["at"] <= monotonic():
            return False
        return link["visits"].get(visit, MAX_CONNECTS) < MAX_CONNECTS

    def connected(self, token: str, visit: str) -> None:
        link = self._tokens[token]
        link["visits"][visit] += 1
        link["closed"] = True

    def live_count(self) -> int:
        return sum(1 for token in self._tokens if self.state(token) == "live")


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


_STYLE = """
:root{color-scheme:light;--ink:#17171a;--ink2:#3f3e3b;--ink3:#5f5e5a;--bg:#e9e7e2;--card:#f7f6f3}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:500 19px/1.4 PodView,-apple-system,system-ui,sans-serif;
-webkit-text-size-adjust:100%;-webkit-font-smoothing:antialiased}
main{min-height:100%;max-width:520px;margin:0 auto;display:flex;flex-direction:column;
padding:calc(env(safe-area-inset-top) + 24px) 20px calc(env(safe-area-inset-bottom) + 20px)}
section{flex:1;display:none;flex-direction:column}
main[data-step=get] .get,main[data-step=add] .add,main[data-step=connect] .connect,main[data-step=done] .done,.say{display:flex}
.top{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:12px;
padding:24px 12px}
.mark{width:112px;height:112px;border-radius:30px;background:var(--ink);color:var(--card);display:grid;
place-items:center;margin-bottom:20px}
.done .mark{border-radius:50%}
.mark svg{width:56px;height:56px}
h1{font-size:36px;line-height:1.1;margin:0;font-weight:800;letter-spacing:-.02em}
p{margin:0;color:var(--ink2);max-width:17em;text-wrap:balance}
p svg{width:24px;height:24px;vertical-align:-4px}
svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
ol{list-style:none;counter-reset:n;margin:12px 0 0;padding:0;display:flex;flex-direction:column;gap:20px;
text-align:left;font-size:21px;font-weight:600}
li{counter-increment:n;display:flex;align-items:center;gap:10px}
li::before{content:counter(n);flex:none;width:40px;height:40px;border-radius:50%;background:var(--card);display:grid;
place-items:center;margin-right:4px}
li svg{flex:none;width:28px;height:28px}
.foot{display:flex;flex-direction:column;gap:8px}
.btn{display:flex;align-items:center;justify-content:center;height:60px;border-radius:30px;border:0;width:100%;
font:inherit;font-weight:700;text-decoration:none;color:var(--card);background:var(--ink);
-webkit-tap-highlight-color:transparent}
.quiet{background:none;color:var(--ink3);font-weight:600;font-size:17px;height:48px}
.btn:active{opacity:.7}
.problem{display:none;margin:0 auto 12px;text-align:center;color:#8e2b22;font-weight:600;font-size:17px}
main[data-problem] .problem{display:block}
"""

# One thing at a time. »Hent genvejen« makes Safari ask and download, so the page then says the four presses that
# are Safari's and Genveje's own; coming back from Genveje shows »Forbind« by itself, also when iOS has put the page
# away meanwhile. The page sees by itself when the shortcut has connected (or is opened again by x-success).
_SCRIPT = """
(function () {
  var main = document.querySelector('main');
  var here = location.origin + location.pathname;
  function step(name) { main.setAttribute('data-step', name); }
  function remember(name) { try { sessionStorage.setItem(here, name); } catch (error) { return; } }
  function recall() { try { return sessionStorage.getItem(here); } catch (error) { return null; } }
  var failed = location.search.indexOf('fejl') > -1;
  if (location.search) history.replaceState(null, '', location.pathname);
  if (main.getAttribute('data-step') === 'done') return;
  if (recall() === 'connect' && !failed) step('connect');
  if (failed) main.setAttribute('data-problem', '');
  var run = 'shortcuts://x-callback-url/run-shortcut?name=' + encodeURIComponent(main.getAttribute('data-name')) +
    '&input=text&text=' + encodeURIComponent(here) + '&x-success=' + encodeURIComponent(here) +
    '&x-error=' + encodeURIComponent(here + '?fejl');
  document.querySelector('[data-run]').setAttribute('href', run);
  function next(name) {
    return function () { main.removeAttribute('data-problem'); remember(name); step(name); };
  }
  document.querySelector('[data-get]').addEventListener('click', function () {
    next('connect')();
    step('add');
  });
  function back() { if (!document.hidden && main.getAttribute('data-step') === 'add') step('connect'); }
  document.addEventListener('visibilitychange', back);
  window.addEventListener('pageshow', function (event) { if (event.persisted) back(); });
  document.querySelectorAll('[data-have]').forEach(function (button) {
    button.addEventListener('click', next('connect'));
  });
  document.querySelector('[data-again]').addEventListener('click', next('get'));
  function look() {
    if (main.getAttribute('data-step') === 'done' || document.hidden) return;
    fetch(here + '/state', {cache: 'no-store'}).then(function (answer) { return answer.json(); })
      .then(function (answer) { if (answer.connected) step('done'); }, function () { return; });
  }
  document.addEventListener('visibilitychange', look);
  setInterval(look, 2000);
})();
"""

_BOX = '<path d="M12 3v12M8.5 11.5L12 15l3.5-3.5M8.5 9H6v12h12V9h-2.5"/>'
_LINK = '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'
# Safari's own mark for its downloads.
_ARROW = '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v8.5M8.5 12.8L12 16.3l3.5-3.5"/>'
_CHECK = '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
_SHARE = '<path d="M12 15V3M8.5 6.5L12 3l3.5 3.5M8.5 10H6v11h12V10h-2.5"/>'


def _svg(path: str, label: str = "") -> str:
    name = f'role="img" aria-label="{label}"' if label else 'aria-hidden="true"'
    return f'<svg viewBox="0 0 24 24" {name}>{path}</svg>'


def _page(nonce: str, body: str, font: str | None, attributes: str = "") -> str:
    face = f'@font-face{{font-family:PodView;src:url({font}) format("woff2");font-weight:400 900}}'
    return (
        '<!doctype html><html lang="da"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '<meta name="theme-color" content="#e9e7e2"><meta name="robots" content="noindex,nofollow">'
        f'<title>PodView</title><style nonce="{nonce}">{face if font else ""}{_STYLE}</style></head>'
        f"<body><main{attributes}>{body}</main></body></html>"
    )


def _top(mark: str, title: str, text: str) -> str:
    return f'<div class="top"><span class="mark">{_svg(mark)}</span><h1>{title}</h1><p>{text}</p></div>'


def setup_page(nonce: str, *, file: str, connected: bool, font: str | None) -> str:
    name = html.escape(SHORTCUT_NAME, quote=True)
    href = html.escape(file, quote=True)
    arrow = _svg(_ARROW, "Overførsler")
    # The presses that are Safari's and Genveje's own, one to a line, by the words on their buttons.
    steps = "".join(
        f"<li>{press}</li>" for press in ("Hent", f"{arrow} i Safari", name, "Tilføj genvej")
    )
    body = (
        '<section class="get">'
        + _top(_BOX, name, "Send opskrifter til væggen med to tryk.")
        + '<p class="problem" role="alert">Det lykkedes ikke. Hent genvejen, og prøv igen.</p>'
        f'<div class="foot"><a class="btn" data-get="" href="{href}" download="{name}.shortcut">'
        "Hent genvejen</a>"
        '<button type="button" class="btn quiet" data-have="">Den er hentet</button></div></section>'
        f'<section class="add"><div class="top"><h1>Tilføj genvejen</h1><ol>{steps}</ol></div>'
        '<div class="foot"><button type="button" class="btn quiet" data-have="">Den er tilføjet</button></div></section>'
        '<section class="connect">'
        + _top(_LINK, "Forbind", "Vælg Åbn og Tillad, når iPhonen spørger.")
        + '<div class="foot"><a class="btn" data-run="" href="#">Forbind</a>'
        '<button type="button" class="btn quiet" data-again="">Hent genvejen</button></div></section>'
        '<section class="done" role="status">'
        + _top(
            _CHECK,
            CONNECTED,
            f"Åbn en opskrift. Tryk {_svg(_SHARE, 'Del')} og vælg {name}.",
        )
        + "</section>"
        f'<script nonce="{nonce}">{_SCRIPT}</script>'
    )
    step = "done" if connected else "get"
    return _page(nonce, body, font, f' data-step="{step}" data-name="{name}"')


def message_page(nonce: str, text: str, font: str | None) -> str:
    title = html.escape(SHORTCUT_NAME)
    top = f'<div class="top"><h1>{title}</h1><p data-message="">{html.escape(text)}</p></div>'
    return _page(nonce, f'<section class="say">{top}</section>', font)


def _respond(nonce: str, text: str, status: int) -> web.Response:
    csp = (
        f"default-src 'none'; style-src 'nonce-{nonce}'; script-src 'nonce-{nonce}'; "
        "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    )
    return web.Response(
        text=text,
        status=status,
        content_type="text/html",
        charset="utf-8",
        headers={**HEADERS, "Content-Security-Policy": csp},
    )


def _answer(payload: dict, status: int = 200) -> web.Response:
    return web.json_response(payload, status=status, headers=HEADERS)


class _View(HomeAssistantView):
    """No Home Assistant login: a live token or one of its visits only."""

    requires_auth = False

    def __init__(self, hass: HomeAssistant) -> None:
        self.hass = hass

    def _font(self) -> str | None:
        digest = panel_health(self.hass).expected_bundle
        return f"{STATIC_BASE}/{digest}/{FONT_ASSET}" if digest else None

    def _say(self, text: str, status: int) -> web.Response:
        nonce = secrets.token_urlsafe(16)
        return _respond(nonce, message_page(nonce, text, self._font()), status)


class RecipeScanView(_View):
    """The QR code's own address: each iPhone goes on to a visit of its own, and the wall sees it at once."""

    url = PATH + "/{token}"
    name = "api:podvoice:recipe_setup"

    async def get(self, request: web.Request, token: str) -> web.Response:
        tokens = setup_tokens(self.hass)
        visit = tokens.visit(token)
        if visit is None:
            return self._say(EXPIRED, 404 if tokens.state(token) == "unknown" else 410)
        recipe_phones(self.hass).push({"event": "scanned"})
        return web.Response(status=303, headers={**HEADERS, "Location": f"{PATH}/{token}/{visit}"})


class RecipeSetupView(_View):
    """The iPhone's page (GET), and the shortcut asking for the address and the code (POST)."""

    url = PATH + "/{token}/{visit}"
    name = "api:podvoice:recipe_setup_visit"

    async def get(self, request: web.Request, token: str, visit: str) -> web.Response:
        state = setup_tokens(self.hass).visit_state(token, visit)
        if state == "expired":
            return self._say(EXPIRED, 410)
        if state == "open" and self.hass.data.get(SHORTCUT_KEY) is None:
            return self._say(NOT_READY, 503)
        nonce = secrets.token_urlsafe(16)
        page = setup_page(
            nonce,
            file=f"{PATH}/{token}/{visit}/genvej/{quote(SHORTCUT_NAME)}.shortcut",
            connected=state == "connected",
            font=self._font(),
        )
        return _respond(nonce, page, 200)

    async def post(self, request: web.Request, token: str, visit: str) -> web.Response:
        tokens = setup_tokens(self.hass)
        if not tokens.may_connect(token, visit):
            return _answer({"message": EXPIRED}, 410)
        try:
            body = json.loads(
                await request.read() if (request.content_length or 0) <= _MAX_BODY else b""
            )
        except ValueError:
            body = None
        result = await read_uploads(self.hass, admin=True)
        shortcut = result.get("shortcut") if result.get("ok") else None
        if not isinstance(shortcut, dict):
            return _answer({"message": UNAVAILABLE}, 503)
        code = shortcut.get("uploadCode")
        if not isinstance(code, str) or not code:
            return _answer({"message": CODE_NOT_SET}, 503)
        # Asked again after the read: two requests at once are still counted one by one.
        if not tokens.may_connect(token, visit):
            return _answer({"message": EXPIRED}, 410)
        tokens.connected(token, visit)
        name = phone_name(body.get("phone") if isinstance(body, dict) else None)
        await recipe_phones(self.hass).connect(name, code)
        address = shortcut.get("address") or f"{request.scheme}://{request.host}{SUBMISSIONS_PATH}"
        # `keep` is what the shortcut writes to its file, as text it reads back as a dictionary.
        return _answer(
            {"message": CONNECTED, "keep": json.dumps({"address": address, "code": code})}
        )


class RecipeShortcutView(_View):
    """The signed shortcut as a download: Safari shows it as text without these headers."""

    url = PATH + "/{token}/{visit}/genvej/{file}"
    name = "api:podvoice:recipe_setup_shortcut"

    async def get(self, request: web.Request, token: str, visit: str, file: str) -> web.Response:
        # The name in the path is the browser's fallback; the header below decides it.
        if file != f"{SHORTCUT_NAME}.shortcut":
            return self._say(EXPIRED, 404)
        if setup_tokens(self.hass).visit_state(token, visit) == "expired":
            return self._say(EXPIRED, 410)
        data = self.hass.data.get(SHORTCUT_KEY)
        if data is None:
            return self._say(NOT_READY, 503)
        disposition = f'attachment; filename="{SHORTCUT_NAME}.shortcut"'
        return web.Response(
            body=data,
            content_type="application/octet-stream",
            headers={**HEADERS, "Content-Disposition": disposition},
        )


class RecipeSetupStateView(_View):
    """Whether this iPhone's shortcut has connected (the page asks while it is shown)."""

    url = PATH + "/{token}/{visit}/state"
    name = "api:podvoice:recipe_setup_state"

    async def get(self, request: web.Request, token: str, visit: str) -> web.Response:
        state = setup_tokens(self.hass).visit_state(token, visit)
        return _answer({"connected": state == "connected"})


async def async_setup_services(hass: HomeAssistant, entry: Any) -> list[str]:
    """Register the websocket command and the pages once per HA run (they outlive an entry reload)."""
    hass.data[SHORTCUT_KEY] = await hass.async_add_executor_job(signed_shortcut)
    if not hass.data.get(_REGISTERED_KEY):
        hass.data[_REGISTERED_KEY] = True
        websocket_api.async_register_command(hass, ws_recipe_setup_link)
        if hass.http is not None:
            for view in (RecipeScanView, RecipeSetupView, RecipeShortcutView, RecipeSetupStateView):
                hass.http.register_view(view(hass))
    return []
