"""The specific thing a spoken »vis mig« means: one recipe or step, a chores day, a light room, an answer.

The words are resolved here to the ids the wall's own screens use; the wall opens it and says what
it now shows (podview/src/panel/wall-navigation.ts). A wall that does not know »item« yet opens the
page alone, and the answer then says so.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any

from . import voice_recipes, voice_rooms, voice_tasks

ITEM_VIEWS = frozenset({"recipes", "tasks", "lights", "answers"})
_STEPS = ("next", "previous")


@dataclass(frozen=True)
class View:
    """What goes to the wall, and the words the model hears about it."""

    wire: dict[str, Any] = field(default_factory=dict)
    title: str = ""


def refused(kind: str, text: str, **extra: Any) -> dict:
    return {"ok": False, "error_kind": kind, "error": text, "retry_allowed": False, **extra}


def valid(args: dict) -> bool:
    destination, item, step = args.get("destination"), args.get("item"), args.get("step")
    return bool(
        "destination" in args
        and set(args) <= {"destination", "item", "step"}
        and isinstance(destination, str)
        and (
            item is None
            or (
                destination in ITEM_VIEWS and isinstance(item, str) and 0 < len(item.strip()) <= 160
            )
        )
        and (step is None or (destination == "recipes" and _step(step) is not None))
    )


def _step(value: Any) -> int | str | None:
    """The tool's step is text: a number, »next« or »previous«."""
    if value in _STEPS:
        return value
    number = int(value) if isinstance(value, str) and value.isdecimal() and len(value) <= 3 else 0
    return number if 1 <= number <= 200 else None


def _recipe(load: Callable[[], list[dict]], args: dict) -> View | dict:
    step = _step(args.get("step"))
    wire: dict[str, Any] = {} if step is None else {"step": step}
    if not args.get("item"):
        return View(wire)
    recipes = load()
    recipe = voice_recipes.one(recipes, args["item"])
    if recipe is None:
        rows = [
            {"id": voice_recipes.recipe_id(row), "title": row["title"]}
            for row in voice_recipes.find(recipes, args["item"])[:5]
        ]
        text = "Flere opskrifter passer. Spørg hvilken." if rows else "Opskriften findes ikke."
        return refused("unknown_item", text, recipes=rows)
    if isinstance(step, int) and step > len(recipe["steps"]):
        return refused("no_step", f"Opskriften har kun {len(recipe['steps'])} trin.")
    return View({"item": voice_recipes.link(recipe), **wire}, recipe["title"])


def _day(text: str, today: date) -> View | dict:
    when = voice_tasks.day(text, today)
    if when is None:
        return refused("unknown_item", "Sig en ugedag, »i dag« eller en dato.")
    if when - timedelta(days=when.weekday()) != today - timedelta(days=today.weekday()):
        return refused("unknown_item", "Pligter på skærmen viser kun denne uge.")
    return View({"item": when.isoformat()}, voice_tasks.WEEKDAYS[when.weekday()])


async def resolve(bridge: Any, room: str, args: dict) -> View | dict:
    """The view to ask the wall for, or a refusal before anything is sent."""
    destination, item = args["destination"], args.get("item")
    try:
        if destination == "recipes":
            return await asyncio.to_thread(_recipe, bridge.recipe_catalog, args)
        if not item:
            return View()
        if destination == "tasks":
            return _day(item, datetime.now(voice_tasks.ZONE).date())
        if destination == "lights":
            areas = await bridge.tools._device_control._ws_read(
                {"type": "config/area_registry/list"}
            )
            names = {row["name"]: row["area_id"] for row in areas}
            matched, known = voice_rooms.resolve(item, list(names))
            if matched is None:
                return refused("unknown_item", "Det rum kender skærmen ikke.", rooms=known[:20])
            return View({"item": names[matched]}, matched)
        answers = bridge.tools.podview_receipts.history(room, bridge.sessions[room])["items"]
        words = item.casefold().split()
        for answer in answers:  # Newest first: the last answer about it is the one they mean.
            if all(word in answer["title"].casefold() for word in words):
                return View({"item": answer["receiptId"]}, answer["title"])
        titles = [answer["title"][:80] for answer in answers[:8]]
        return refused("unknown_item", "Det svar er ikke gemt på skærmen.", answers=titles)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, TimeoutError):
        return refused("item_unavailable", "Det kan ikke slås op lige nu. Åbn siden i stedet.")


async def shown(bridge: Any, view: View, receipt: dict) -> dict:
    """What the wall says it shows now, never more than that."""
    wire, result = view.wire, {}
    if "item" in wire:
        if receipt.get("item") != wire["item"]:
            return {"note": "Siden er åben, men ikke det, der blev bedt om. Sig det."}
        result["item"] = view.title
    if "step" not in wire:
        return result
    if receipt.get("state") == "finished":
        return {**result, "note": "Alle opskriftens trin er gjort."}
    if receipt.get("state") == "other_recipe":
        return {**result, "note": "En anden opskrift er i gang. Den afsluttes på skærmen først."}
    step = receipt.get("step")
    try:
        recipes = await asyncio.to_thread(bridge.recipe_catalog)
        recipe = next(row for row in recipes if voice_recipes.link(row) == receipt.get("item"))
        if type(step) is int and 1 <= step <= len(recipe["steps"]):
            return voice_recipes.step_result(recipe, step)
    except (OSError, ValueError, TypeError, KeyError, StopIteration):
        pass
    return {**result, "note": "Siden er åben, men trinnet er ikke bekræftet."}
