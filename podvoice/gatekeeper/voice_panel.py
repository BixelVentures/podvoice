"""Voice reaches the wall's own functions through a few small tools.

One tool per screen, because the whole list is sent with every talk. Each one uses the source or
the Home Assistant service the wall itself uses, sends a change at most once, and answers with
what that source confirmed. Deletion, photos and settings stay with the finger.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from . import podview_room_player, voice_devices, voice_queue, voice_recipes, voice_tasks
from .execution_policy import Risk
from .integration_rules import MUSIC_SERVICES, ROBOT_DOCK
from .talk import NAVIGATION_TOOL

NAMES = frozenset({voice_recipes.NAME, voice_tasks.NAME, voice_queue.NAME}) | {
    voice_devices.ROBOT,
    voice_devices.CAR,
}
# What the backend must know beyond a tool's own description, only for the tools a session has.
_GUIDANCE = {
    voice_recipes.NAME: (
        "Familiens opskrifter læses med podview_recipes, aldrig fra hukommelsen eller web, når de "
        "spørger til deres egne. Læs ét trin ad gangen; »næste« og »forrige« er trinnet efter eller "
        "før det sidst læste, men »næste sang« er musikken. Et læst trin er ikke en udført opgave: "
        "hold samtalen åben, mens der laves mad."
    ),
    voice_tasks.NAME: (
        "Pligter er familiens fælles og læses og ændres uden ekstra ja med podview_tasks, aldrig HA's "
        "lister. Varer og indkøb hører til HA's indkøbsliste, aldrig pligterne. Kryds kun af, når "
        "brugeren siger, at pligten er gjort. Sig kun, at noget er gemt, når resultatet er ok."
    ),
    voice_queue.NAME: (
        "»Sæt … i kø« og »spil … bagefter« er podview_queue add uden ekstra ja; »spil …« alene er "
        "podview_play_music. Ét nummer frem eller tilbage er medieværktøjet, et bestemt i køen er play."
    ),
    voice_devices.ROBOT: (
        "Robottens status, pause, afslut, hjem og basens handlinger er altid podview_robot, også når "
        "andre værktøjer kan det samme. En ny rengøring startes som før, aldrig herfra."
    ),
    voice_devices.CAR: (
        "Bilens tilstand og sædevarme er podview_car. Lås op, bagagerum og tænd klima går gennem HA's "
        "funktioner og kræver altid et ja."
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
        # Two chores said in one breath, or in two rooms, never fight over the same revision.
        self._tasks_lock = asyncio.Lock()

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
        if tools.integration_rules.robots and ROBOT_DOCK in tools.integration_rules.services:
            rows.append(voice_devices.ROBOT_DECLARATION)
        if tools.integration_rules.vehicles:
            rows.append(voice_devices.CAR_DECLARATION)
        return rows

    @staticmethod
    def risk(name: str, args: dict) -> Risk:
        reading = "seat" not in args if name == voice_devices.CAR else args.get("op") == "read"
        return Risk.READ_ONLY if reading or name == voice_recipes.NAME else Risk.LOW_RISK

    async def dispatch(self, name: str, args: dict, current: Callable[[], bool]) -> dict:
        if name == voice_tasks.NAME:
            tools = self.router
            async with self._tasks_lock:
                return await voice_tasks.run(tools.home_event_connect, tools._token, args, current)
        if name == voice_queue.NAME:
            return await voice_queue.run(self.bridge, args, current)
        if name in (voice_devices.ROBOT, voice_devices.CAR):
            return await voice_devices.run(self.router.integration_rules, name, args, current)
        return await asyncio.to_thread(voice_recipes.read, self.bridge.recipe_catalog, args)
