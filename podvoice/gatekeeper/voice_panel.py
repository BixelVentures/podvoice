"""Voice reaches the wall's own functions through a few small tools.

One tool per screen, because the whole list is sent with every talk. Each one uses the source or
the Home Assistant service the wall itself uses, sends a change at most once, and answers with
what that source confirmed. Deletion, photos and settings stay with the finger.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any

from . import voice_recipes
from .execution_policy import Risk

NAMES = frozenset({voice_recipes.NAME})
# What the backend must know beyond a tool's own description, only for the tools a session has.
_GUIDANCE = {
    voice_recipes.NAME: (
        "Familiens opskrifter læses med podview_recipes, aldrig fra hukommelsen eller web, når de "
        "spørger til deres egne. Læs ét trin ad gangen; »næste« og »forrige« er trinnet efter eller "
        "før det sidst læste. Et læst trin er ikke en udført opgave: hold samtalen åben, mens der "
        "laves mad."
    ),
}


def guidance(names: list[str]) -> str:
    """The backend's short rules for the panel tools this session declares."""
    rows = [f"- {text}" for name, text in _GUIDANCE.items() if name in names]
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
        return rows

    @staticmethod
    def risk(name: str, args: dict) -> Risk:
        return Risk.READ_ONLY

    async def dispatch(self, name: str, args: dict, current: Callable[[], bool]) -> dict:
        return await asyncio.to_thread(voice_recipes.read, self.bridge.recipe_catalog, args)
