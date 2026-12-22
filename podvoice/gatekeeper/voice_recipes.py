"""Voice reads the household's own recipes from the add-on's catalogue, one small piece at a time.

The catalogue is the one Opskrifter on the wall shows. A recipe is named by a short id made from
its source link; the link itself never reaches the model. Nothing here changes a recipe or the
wall's cooking session.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Callable

from .data_result import fitted, missed, refused
from .voice_rooms import _variants

NAME = "podview_recipes"
STEP_CHARS = 700
_FILLERS = frozenset({"opskrift", "opskriften", "opskrifter", "med", "og", "på", "til", "for"})
# The first duration a step names, read exactly as the wall's step timer reads it
# (screens/recipe/model.ts); tests/fixtures/recipe_step_minutes.json holds for both.
_FRACTIONS = {"¼": 0.25, "½": 0.5, "¾": 0.75, "⅓": 1 / 3, "⅔": 2 / 3}
_AMOUNT = r"(?:\d+(?:[.,]\d+)?(?: ?[¼½¾⅓⅔]| \d/\d)?|[¼½¾⅓⅔]|\d/\d)"
_WORDS = {"halvanden": 1.5, "halv": 0.5, "en halv": 0.5}
_MINUTES = r"min\b|minut(?:ter)?\b"
_DURATION = re.compile(
    rf"(?:({_AMOUNT})(?:\s?[\u2013-]\s?{_AMOUNT})?|(?:^|[^\wæøåé])(halvanden|(?:en )?halv|en|én))\s?"
    rf"({_MINUTES}|timer?\b|t\b\.?)(?:\s*(?:og\s+|,\s*)?(\d{{1,2}})\s?(?:{_MINUTES}))?",
    re.IGNORECASE,
)

DECLARATION = {
    "name": NAME,
    "description": (
        "Læs familiens egne opskrifter. query finder dem på ret eller ingrediens (tom = alle). "
        "recipe (id herfra) læser ingredienserne; med step kun det ene trin. Læs videre med from, "
        "når more_from findes. Et trins timer startes med podvoice_start_timer og trinnets timer. "
        "Ændrer og sletter intet."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "query": {"type": "string", "maxLength": 80},
            "recipe": {"type": "string", "maxLength": 80},
            "step": {"type": "integer", "minimum": 1, "maximum": 200},
            "from": {"type": "integer", "minimum": 0},
        },
        "additionalProperties": False,
    },
}


def link(recipe: dict) -> str:
    return recipe["source"]["url"]


def recipe_id(recipe: dict) -> str:
    return hashlib.sha256(link(recipe).encode()).hexdigest()[:8]


def _words(text: str) -> list[str]:
    return [
        word
        for word in re.split(r"[^0-9a-zæøåéü]+", text.casefold())
        if word not in _FILLERS | {""}
    ]


def _lines(recipe: dict) -> list[str]:
    """The ingredient lines in order; a named group is its own line."""
    groups = recipe.get("groups") or [{"title": "", "lines": recipe.get("ingredients") or []}]
    lines: list[str] = []
    for group in groups:
        if len(groups) > 1 and group.get("title"):
            lines.append(f"{group['title']}:")
        lines.extend(str(line) for line in group.get("lines", []))
    return lines


def find(recipes: list[dict], query: str) -> list[dict]:
    """Every word of the query is in the title, else in the title, category or ingredients."""
    words = _words(query)
    if not words:
        return recipes

    def holds(text: str) -> bool:
        folded = text.casefold()
        return all(any(form in folded for form in _variants(word)) for word in words)

    named = [row for row in recipes if holds(row["title"])]
    return named or [
        row
        for row in recipes
        if holds(" ".join([row["title"], *(row.get("categories") or []), *_lines(row)]))
    ]


def one(recipes: list[dict], hint: str) -> dict | None:
    """The one recipe an id or a title names; never a guess between several."""
    wanted = hint.strip().casefold()
    exact = [row for row in recipes if wanted in (recipe_id(row), row["title"].strip().casefold())]
    found = exact or (find(recipes, hint) if _words(hint) else [])
    return found[0] if len(found) == 1 else None


def _amount(text: str) -> float:
    """»1½«, »1 1/2«, »½«, »1/2« and »0,5« as a number."""
    total = 0.0
    for part in re.findall(r"\d+/\d+|[¼½¾⅓⅔]|\d+(?:[.,]\d+)?", text):
        above, _, below = part.partition("/")
        total += _FRACTIONS.get(part) or float(above.replace(",", ".")) / int(below or 1)
    return total


def timer(recipe: dict, index: int) -> dict | None:
    """The step's timer, named as the wall names it, so the wall's step shows it running."""
    match = _DURATION.search(recipe["steps"][index])
    if match is None:
        return None
    number, word, unit, more = match.groups()
    value = _amount(number) if number else _WORDS.get(word.lower(), 1.0)
    minutes = value if unit.lower().startswith("min") else value * 60 + int(more or 0)
    if not 1 <= minutes <= 24 * 60:
        return None
    name = _phase(recipe, index) or f"{recipe['title']}, trin {index + 1}"
    return {"seconds": int(minutes + 0.5) * 60, "name": name[:120]}


def _phase(recipe: dict, index: int) -> str | None:
    phases = recipe.get("phases")
    if isinstance(phases, dict):
        value = phases.get(str(index))
    else:
        value = phases[index] if isinstance(phases, list) and index < len(phases) else None
    return value.strip() or None if isinstance(value, str) else None


def step_result(recipe: dict, step: int, start: int = 0) -> dict:
    index = step - 1
    text = recipe["steps"][index]
    piece = text[start : start + STEP_CHARS]
    result = {
        "recipe": recipe_id(recipe),
        "title": recipe["title"],
        "step": step,
        "steps": len(recipe["steps"]),
        "text": piece,
    }
    if start + STEP_CHARS < len(text):
        result["more_from"] = start + STEP_CHARS
    if phase := _phase(recipe, index):
        result["phase"] = phase
    if found := timer(recipe, index):
        result["timer"] = found
    return result


def _row(recipe: dict) -> dict:
    row = {"id": recipe_id(recipe), "title": recipe["title"], "steps": len(recipe["steps"])}
    if time := recipe.get("totalTime") or recipe.get("cookingTime"):
        row["time"] = time
    return row


def read(load: Callable[[], list[dict]], args: dict) -> dict:
    """One bounded piece of the catalogue; blocking file read, called off the event loop."""
    try:
        recipes = [row for row in load() if row.get("steps") and row.get("title")]
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return refused("recipes_unavailable", "Opskrifterne kan ikke læses lige nu.")
    start = args.get("from", 0)
    hint = args.get("recipe")
    if not hint:
        found = find(recipes, args.get("query", ""))
        if not found:
            text = "Ingen af familiens opskrifter hedder det eller har det i sig."
            return missed("no_results", text, "recipes", [_row(row) for row in recipes])
        data = fitted(
            {"count": len(found)}, "recipes", [_row(row) for row in found], start, "more_from"
        )
        return {"ok": True, "data": data}
    recipe = one(recipes, hint)
    if recipe is None:
        rows = [_row(row) for row in find(recipes, hint)[:5]]
        if rows:
            return refused("ambiguous", "Flere opskrifter passer. Spørg hvilken.", recipes=rows)
        text = "Den opskrift har familien ikke."
        return missed("unknown_recipe", text, "recipes", [_row(row) for row in recipes])
    step = args.get("step")
    if step is not None:
        if step > len(recipe["steps"]):
            return refused("no_step", f"Opskriften har kun {len(recipe['steps'])} trin.")
        return {"ok": True, "data": step_result(recipe, step, start)}
    base = {"recipe": recipe_id(recipe), "title": recipe["title"], "steps": len(recipe["steps"])}
    if recipe.get("portions"):
        base["portions"] = recipe["portions"]
    return {"ok": True, "data": fitted(base, "ingredients", _lines(recipe), start, "more_from")}
