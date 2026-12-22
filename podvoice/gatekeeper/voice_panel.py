"""Voice reaches the wall's own functions through a few small tools.

One tool per screen, because the whole list is sent with every talk. Each one uses the source or
the Home Assistant service the wall itself uses, sends a change at most once, and answers with
what that source confirmed. Deletion, photos and settings stay with the finger.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from . import podview_room_player, voice_queue, voice_recipes, voice_tasks
from .execution_policy import Risk
from .integration_rules import MUSIC_SERVICES
from .talk import NAVIGATION_TOOL

NAMES = frozenset({voice_recipes.NAME, voice_tasks.NAME, voice_queue.NAME})
# What the backend must know beyond a tool's own description, only for the tools a session has.
_GUIDANCE = {
    voice_recipes.NAME: (
        "Familiens opskrifter læses med podview_recipes, aldrig fra hukommelsen eller web, når de "
        "spørger til deres egne. Læs ét trin ad gangen; »næste« og »forrige« er trinnet efter eller "
        "før det sidst læste. Et læst trin er ikke en udført opgave: hold samtalen åben, mens der "
        "laves mad."
    ),
    voice_tasks.NAME: (
        "Pligter læses og ændres med podview_tasks, aldrig HA's lister. Kryds kun af, når brugeren "
        "siger, at pligten er gjort. Sig kun, at noget er gemt, når resultatet er ok."
    ),
}


def guidance(names: list[str]) -> str:
    """The backend's short rules for the panel tools this session declares."""
    rows = [f"- {text}" for name, text in _GUIDANCE.items() if name in names]
    if voice_recipes.NAME in names and NAVIGATION_TOOL in names:
        rows.append(
            "- Laver de mad ved skærmen, er »næste trin«, »forrige« og »gå til trin 3« "
            "podview_navigate med recipes og step: skærmen følger med, og resultatet er trinnets "
            "tekst, som du læser op."
        )
    if not rows:
        return ""
    return "\n\n# SKÆRMENS FUNKTIONER\n" + "\n".join(
        [
            *rows,
            "- Sletning, fotos og indstillinger klares med fingeren på skærmen. Sig det kort.",
        ]
    )


class VoicePanel:
    def __init__(self, router: Any) -> None:
        self.router = router

    @property
    def bridge(self) -> Any:
        return self.router._podview_music_owner

    def declarations(self) -> list[dict]:
        rows = []
        if getattr(self.bridge, "recipe_catalog_path", None) is not None:
            rows.append(voice_recipes.DECLARATION)
        tools = self.router
        if tools.integration_rules.services and tools.home_event_connect is not None:
            rows.append(voice_tasks.DECLARATION)
        if (
            callable(getattr(self.bridge, "voice_music_start_target", None))
            and MUSIC_SERVICES <= tools.integration_rules.services
            and podview_room_player.available(tools)
        ):
            rows.append(voice_queue.DECLARATION)
        return rows

    @staticmethod
    def risk(name: str, args: dict) -> Risk:
        if name in (voice_tasks.NAME, voice_queue.NAME) and args.get("op") != "read":
            return Risk.LOW_RISK
        return Risk.READ_ONLY

    async def dispatch(self, name: str, args: dict, current: Callable[[], bool]) -> dict:
        if name == voice_tasks.NAME:
            tools = self.router
            return await voice_tasks.run(tools.home_event_connect, tools._token, args, current)
        if name == voice_queue.NAME:
            return await voice_queue.run(self.bridge, args, current)
        return await asyncio.to_thread(voice_recipes.read, self.bridge.recipe_catalog, args)
