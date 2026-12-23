"""After the switch the public repository holds only what Home Assistant needs to offer an update."""

from __future__ import annotations

import importlib.util
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[2]
SPEC = importlib.util.spec_from_file_location("butik", ROOT / "scripts" / "butik.py")
assert SPEC and SPEC.loader
butik = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(butik)
CI = (ROOT / ".github/workflows/ci.yml").read_text()


def files(folder: Path) -> list[str]:
    return sorted(
        path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file()
    )


def test_the_shop_window_is_the_same_add_on_with_the_private_image_and_nothing_else(
    tmp_path,
) -> None:
    butik.write(ROOT, tmp_path)

    assert files(tmp_path) == ["README.md", "podvoice/config.yaml", "repository.yaml"]
    shown = (tmp_path / "podvoice" / "config.yaml").read_text()
    source = butik.without_comments((ROOT / "podvoice" / "config.yaml").read_text())
    assert "#" not in shown
    # The same folder, slug, options and rights: Home Assistant sees the add-on it already has.
    kept = [line for line in source.splitlines() if not line.startswith(("image:", "description:"))]
    assert [line for line in shown.splitlines() if line in kept] == kept
    assert sorted(set(shown.splitlines()) - set(kept)) == [
        'description: "Privat tilføjelse"',
        'image: "ghcr.io/bixelventures/{arch}-podvoice-privat"',
    ]
    assert 'maintainer: "BixelVentures"' in (tmp_path / "repository.yaml").read_text()


def test_a_hash_inside_a_text_is_not_a_comment() -> None:
    text = "a: \"x # y\" # note\n# whole line\nb: 'it''s # z'\nc: 1#2   # note\n"
    assert butik.without_comments(text) == "a: \"x # y\"\nb: 'it''s # z'\nc: 1#2\n"


def test_the_shop_window_never_goes_back_to_an_older_version(tmp_path) -> None:
    butik.write(ROOT, tmp_path)
    config = tmp_path / "podvoice" / "config.yaml"
    config.write_text(butik.VERSION.sub('version: "99.0.0"', config.read_text()))
    before = config.read_text()
    with pytest.raises(SystemExit):
        butik.write(ROOT, tmp_path)
    assert config.read_text() == before


CURL = """#!/bin/bash
case "$*" in
  *"/token?"*) [ "$TOKEN_STATUS" = 200 ] && echo '{"token":"t"}' > "$OUT_FILE"; printf '%s' "$TOKEN_STATUS" ;;
  *"/manifests/"*) printf '%s' "$MANIFEST_STATUS" ;;
esac
"""


@pytest.mark.parametrize(
    "token,manifest,code",
    [
        ("403", "000", 0),
        ("401", "000", 0),
        ("200", "401", 0),
        ("200", "403", 0),
        ("200", "200", 1),  # anyone can fetch it: stop before the code is uploaded
        ("200", "404", 1),  # just pushed, so this proves nothing
        ("000", "000", 1),
        ("500", "000", 1),
    ],
)
def test_the_package_is_proven_private_with_an_empty_note_before_code_is_uploaded(
    tmp_path, token, manifest, code
) -> None:
    calls = tmp_path / "calls"
    stubs = {"docker": f'#!/bin/bash\ncat > {tmp_path}/dockerfile\necho "$*" >> {calls}\n'}
    stubs["curl"] = CURL
    stubs["sleep"] = "#!/bin/bash\n"
    for name, body in stubs.items():
        (tmp_path / name).write_text(body)
        (tmp_path / name).chmod(0o755)
    done = subprocess.run(
        ["bash", str(ROOT / "scripts" / "privat_pakke.sh"), "ghcr.io/owner/aarch64-app-privat"],
        env={
            **os.environ,
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "TOKEN_STATUS": token,
            "MANIFEST_STATUS": manifest,
            "OUT_FILE": str(tmp_path / "token.json"),
            "RUNNER_TEMP": str(tmp_path),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == code, done.stdout + done.stderr
    assert "ghcr.io/owner/aarch64-app-privat:start" in calls.read_text()
    assert "FROM scratch" in (tmp_path / "dockerfile").read_text()


def test_every_image_push_goes_to_the_private_package_when_the_repository_is_private() -> None:
    choice = (
        "ADDON_IMAGE: ghcr.io/bixelventures/aarch64-"
        "${{ github.event.repository.private && 'podvoice-privat' || 'addon-podvoice' }}"
    )
    assert choice in CI
    pushes = [part for part in CI.split("uses: docker/build-push-action@v6")[1:]]
    assert len(pushes) == 2
    for part in pushes:
        tags = part.split("tags:", 1)[1].split("labels:", 1)[0]
        assert "ghcr.io" not in tags and "env.ADDON_IMAGE" in tags
    check = 'run: bash scripts/privat_pakke.sh "$ADDON_IMAGE"'
    for job in ("  build-addon:\n", "  publish-addon:\n"):
        body = CI.split(job, 1)[1].split("uses: docker/build-push-action@v6", 1)[0]
        assert check in body


def test_the_shop_window_changes_only_after_the_image_and_only_when_private() -> None:
    job = CI.split("  butik:\n", 1)[1]
    assert "needs: [publish-addon]" in job
    assert "github.event.repository.private" in job.split("steps:", 1)[0]
    assert "secrets.BUTIK_NOEGLE" in job
    release = (ROOT / ".github/workflows/ha-component-release.yml").read_text()
    # A private repository has no HACS readers: neither job may spend minutes there.
    assert release.count("!github.event.repository.private") == 2
