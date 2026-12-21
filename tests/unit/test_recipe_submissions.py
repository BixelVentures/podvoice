import json
from concurrent.futures import ThreadPoolExecutor

import pytest

from gatekeeper.recipe_submissions import RecipeRejectedError, RecipeStorageError, RecipeSubmissions


def _reviewed(url):
    return {
        "source": {"url": url, "files": ["private-copy"]},
        "title": "Rugbrød",
        "publisher": "Bager",
        "categories": ["Brød og bagværk"],
        "groups": [{"title": "Dej", "lines": ["500 g mel"]}],
        "steps": ["Bland dejen"],
    }


def test_rejected_recipe_stays_private_and_is_returned_on_retry(tmp_path):
    path = tmp_path / "catalog.json"
    catalog = RecipeSubmissions(path)
    submitted = catalog.submit("https://example.test/recipe/?utm_campaign=abc&servings=4#steps")
    assert submitted["status"] == "received"
    same_recipe = "https://example.test/recipe?servings=4"
    rejected = catalog.reject(same_recipe, "not_recipe")
    assert rejected["status"] == "rejected"

    stored = json.loads(path.read_bytes())
    assert len(stored["recipes"]) == 8
    rejection = stored["submissions"][submitted["id"]]["rejection"]
    assert rejection["reason"] == "not_recipe"
    assert rejection["at"] >= stored["submissions"][submitted["id"]]["receivedAt"]

    reopened = RecipeSubmissions(path)
    assert reopened.receipt(submitted["id"]) == rejected
    assert reopened.submit(same_recipe) == rejected
    assert reopened.reject(same_recipe, "unreadable") == rejected
    assert reopened.list_submissions()[0]["rejection"] == rejection
    with pytest.raises(RecipeRejectedError):
        reopened.publish(_reviewed(same_recipe))
    assert submitted["id"] not in json.loads(path.read_bytes())["recipes"]


def test_reviewed_recipe_can_be_published_and_phone_receipt_is_updated(tmp_path):
    path = tmp_path / "catalog.json"
    catalog = RecipeSubmissions(path)
    recipe = _reviewed("https://example.test/recipe")
    pending = catalog.submit(recipe["source"]["url"])
    with pytest.raises(ValueError):
        catalog.publish({**recipe, "groups": []})
    saved = catalog.publish(recipe)
    assert saved == {"id": pending["id"], "status": "saved", "message": "Gemt"}
    assert catalog.receipt(pending["id"]) == saved
    # Changed: a link that is already in the catalog is reported as a duplicate.
    assert catalog.submit(recipe["source"]["url"])["message"] == "Findes allerede: Rugbrød"
    assert catalog.list_submissions() == []
    assert json.loads(path.read_bytes())["recipes"][pending["id"]]["source"]["files"] == []


def test_upload_history_isolates_incomplete_receipts_without_changing_the_store(tmp_path):
    path = tmp_path / "catalog.json"
    store = RecipeSubmissions(path)
    url = "https://example.test/good"
    receipt = store.submit(url)
    store.publish(_reviewed(url))
    state = json.loads(path.read_bytes())
    valid = state["submissions"][receipt["id"]]
    broken = {
        "pending": {"url": url},
        "missing": {"id": "missing"},
        "mismatch": valid,
        "broken": None,
    }
    state["submissions"] = {**broken, **state["submissions"]}
    path.write_text(json.dumps(state))
    before = path.read_bytes()

    rows = store.upload_history()
    assert [(row["id"], row["status"]) for row in rows] == [(receipt["id"], "saved")]
    assert path.read_bytes() == before


@pytest.mark.parametrize(
    "changes",
    [
        {"updatedAt": "yesterday"},
        {"receivedAt": None},
        {"url": "https://example.test/wrong-link"},
        {"rejection": {"reason": "unknown"}},
        {"rejection": ["blocked"]},
        {"status": "duplicate", "duplicateOf": []},
    ],
)
def test_bad_row_cannot_hide_a_concurrent_import(tmp_path, changes):
    path = tmp_path / "catalog.json"
    store = RecipeSubmissions(path)
    bad = store.submit("https://example.test/bad")
    good = store.submit("https://example.test/good")
    store.begin_import(good["id"])
    state = json.loads(path.read_bytes())
    state["submissions"][bad["id"]].update(changes)
    path.write_text(json.dumps(state))

    rows = store.upload_history()
    assert [(row["id"], row["status"]) for row in rows] == [(good["id"], "importing")]


def test_concurrent_submissions_are_not_lost_and_invalid_store_is_preserved(tmp_path):
    path = tmp_path / "catalog.json"
    catalog = RecipeSubmissions(path)
    urls = [f"https://example.test/recipe-{index}" for index in range(12)]
    with ThreadPoolExecutor() as pool:
        list(pool.map(catalog.submit, urls + urls))
    assert len(catalog.list_submissions()) == len(urls)

    path.write_text('{"recipes": []}')
    with pytest.raises(RecipeStorageError):
        catalog.submit("https://example.test/new")
    assert path.read_text() == '{"recipes": []}'


def test_a_deleted_recipe_leaves_the_catalog_with_its_receipt_and_links(tmp_path):
    path = tmp_path / "catalog.json"
    catalog = RecipeSubmissions(path)
    recipe = _reviewed("https://example.test/rugbroed")
    pending = catalog.submit(recipe["source"]["url"])
    catalog.publish(recipe, aliases=["https://example.test/opskrift/rugbroed"])
    seeds = json.loads(path.read_bytes())["recipes"]
    seed_id, seed = next((key, value) for key, value in seeds.items() if key != pending["id"])

    # Named by its source link as the catalog shows it (tracking parameters and a trailing slash are the same link).
    assert catalog.delete("https://example.test/rugbroed/?utm_source=x") is True
    stored = json.loads(path.read_bytes())
    assert pending["id"] not in stored["recipes"]
    assert pending["id"] not in stored["submissions"]
    assert pending["id"] not in stored.get("aliases", {}).values()
    assert catalog.delete(recipe["source"]["url"]) is False
    # Shared again, it is a new upload.
    assert catalog.submit(recipe["source"]["url"])["status"] == "received"

    # A bundled recipe stays deleted: the catalog is seeded once.
    assert catalog.delete(seed["source"]["url"]) is True
    assert seed_id not in RecipeSubmissions(path)._read()["recipes"]
    assert len(json.loads(path.read_bytes())["recipes"]) == len(seeds) - 2
    with pytest.raises(ValueError):
        catalog.delete("ftp://example.test/rugbroed")
