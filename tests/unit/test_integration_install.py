"""The add-on puts its own matching integration into Home Assistant's config folder.

Every test runs the real routine against a temporary config folder.
"""

from __future__ import annotations

import errno
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from gatekeeper import integration_install as install

ROOT = Path(__file__).parents[2]
SOURCE = ROOT / "custom_components" / "podvoice"


def tree(folder: Path) -> dict[str, bytes]:
    return {
        path.relative_to(folder).as_posix(): path.read_bytes()
        for path in sorted(folder.rglob("*"))
        if path.is_file() and "__pycache__" not in path.parts
    }


def set_version(folder: Path, version: object) -> None:
    manifest = json.loads((folder / "manifest.json").read_text())
    manifest["version"] = version
    (folder / "manifest.json").write_text(json.dumps(manifest))


@pytest.fixture
def bundle(tmp_path: Path) -> Path:
    folder = tmp_path / "image" / "podvoice"
    shutil.copytree(SOURCE, folder, ignore=shutil.ignore_patterns("__pycache__"))
    set_version(folder, "0.2.0")
    return folder


@pytest.fixture
def config(tmp_path: Path) -> Path:
    folder = tmp_path / "homeassistant"
    neighbour = folder / "custom_components" / "hacs"
    neighbour.mkdir(parents=True)
    (neighbour / "manifest.json").write_text('{"domain": "hacs", "version": "2.0.5"}')
    (folder / "configuration.yaml").write_text("default_config:\n")
    return folder


def installed(config: Path) -> Path:
    return config / "custom_components" / "podvoice"


def put_old(config: Path, bundle: Path, version: str = "0.1.9") -> Path:
    target = installed(config)
    shutil.copytree(bundle, target)
    set_version(target, version)
    (target / "retired.py").write_text("OLD = True\n")
    (target / "__pycache__").mkdir()
    (target / "__pycache__" / "panel.cpython-314.pyc").write_bytes(b"x")
    return target


def untouched(config: Path) -> None:
    """Nothing but our own folder may ever change, and no work folder stays behind."""
    assert (config / "configuration.yaml").read_text() == "default_config:\n"
    assert sorted(path.name for path in config.iterdir()) == [
        "configuration.yaml",
        "custom_components",
    ]
    assert "hacs" in [path.name for path in (config / "custom_components").iterdir()]


def test_a_home_without_the_integration_gets_the_complete_copy(bundle, config) -> None:
    result = install.install(bundle, config)

    assert (result.outcome, result.version, result.previous) == ("installed", "0.2.0", None)
    assert result.restart_needed
    assert tree(installed(config)) == tree(bundle)
    untouched(config)


def test_a_home_without_any_custom_components_folder_gets_one(bundle, tmp_path) -> None:
    config = tmp_path / "fresh"
    config.mkdir()
    assert install.install(bundle, config).outcome == "installed"
    assert tree(installed(config)) == tree(bundle)


def test_an_older_integration_is_replaced_whole(bundle, config) -> None:
    put_old(config, bundle)
    result = install.install(bundle, config)

    assert (result.outcome, result.previous) == ("updated", "0.1.9")
    assert tree(installed(config)) == tree(bundle)  # retired.py is gone
    assert not (installed(config) / "__pycache__").exists()
    untouched(config)


def test_the_same_integration_is_left_alone_and_asks_for_no_restart(bundle, config) -> None:
    install.install(bundle, config)
    target = installed(config)
    (target / "__pycache__").mkdir()  # Home Assistant writes these while it runs
    (target / "__pycache__" / "panel.cpython-314.pyc").write_bytes(b"x")
    before = target.stat().st_ino

    result = install.install(bundle, config)

    assert (result.outcome, result.restart_needed) == ("current", False)
    assert target.stat().st_ino == before


def test_the_copy_hacs_made_of_the_same_release_counts_as_current(bundle, config) -> None:
    # During the bridge both HACS and the add-on may deliver; the second one changes nothing.
    shutil.copytree(bundle, installed(config))
    assert install.install(bundle, config).outcome == "current"


def test_a_newer_integration_is_never_downgraded(bundle, config) -> None:
    target = put_old(config, bundle, "0.10.0")  # numerically newer than 0.2.0
    before = tree(target)
    result = install.install(bundle, config)

    assert (result.outcome, result.version, result.previous) == ("newer_kept", "0.2.0", "0.10.0")
    assert not result.restart_needed
    assert tree(target) == before


@pytest.mark.parametrize("damage", ["truncated-file", "missing-file", "bad-json", "no-manifest"])
def test_a_damaged_copy_of_the_integration_is_repaired(bundle, config, damage) -> None:
    install.install(bundle, config)
    target = installed(config)
    if damage == "truncated-file":
        (target / "panel.py").write_bytes(b"")
    elif damage == "missing-file":
        (target / "panel.py").unlink()
    elif damage == "bad-json":
        (target / "manifest.json").write_text("{")
    else:
        (target / "manifest.json").unlink()

    assert install.install(bundle, config).outcome == "updated"
    assert tree(target) == tree(bundle)


def test_someone_elses_folder_or_link_is_never_replaced(bundle, config, tmp_path) -> None:
    target = installed(config)
    target.mkdir()
    (target / "manifest.json").write_text('{"domain": "other", "version": "0.0.1"}')
    with pytest.raises(install.InstallError):
        install.install(bundle, config)
    assert list(tree(target)) == ["manifest.json"]

    shutil.rmtree(target)
    checkout = tmp_path / "checkout"
    shutil.copytree(bundle, checkout)
    set_version(checkout, "0.1.0")
    target.symlink_to(checkout)
    with pytest.raises(install.InstallError):
        install.install(bundle, config)
    assert target.is_symlink()
    untouched(config)


def test_no_mapped_config_folder_is_a_quiet_no(bundle, tmp_path) -> None:
    result = install.install(bundle, tmp_path / "absent")
    assert (result.outcome, result.restart_needed) == ("no_config", False)
    assert not (tmp_path / "absent").exists()


@pytest.mark.parametrize("missing", ["manifest.json", "__init__.py"])
def test_an_incomplete_bundle_is_refused_before_anything_is_written(
    bundle, config, missing
) -> None:
    target = put_old(config, bundle)
    before = tree(target)
    (bundle / missing).unlink()
    with pytest.raises(install.InstallError):
        install.install(bundle, config)
    assert tree(target) == before
    untouched(config)


def fail_with(code: int):
    def fail(*_args, **_kwargs):
        raise OSError(code, os.strerror(code))

    return fail


@pytest.mark.parametrize("code", [errno.EROFS, errno.ENOSPC], ids=["read-only", "disk-full"])
def test_a_failed_copy_keeps_the_running_integration(bundle, config, monkeypatch, code) -> None:
    target = put_old(config, bundle)
    before = tree(target)
    copied = []

    def copy(source, destination):
        if len(copied) == 7:
            fail_with(code)()
        copied.append(source)
        return shutil.copyfile(source, destination)

    monkeypatch.setattr(install, "_copy_file", copy)
    with pytest.raises(OSError):
        install.install(bundle, config)
    assert tree(target) == before
    untouched(config)


def test_a_copy_that_differs_from_the_bundle_is_never_activated(
    bundle, config, monkeypatch
) -> None:
    target = put_old(config, bundle)
    before = tree(target)

    def corrupting(source, destination):
        data = Path(source).read_bytes()
        Path(destination).write_bytes(data[:-1] if Path(source).name == "panel.py" else data)

    monkeypatch.setattr(install, "_copy_file", corrupting)
    with pytest.raises(install.InstallError):
        install.install(bundle, config)
    assert tree(target) == before
    untouched(config)


@pytest.mark.parametrize("exchange", [True, False], ids=["exchange", "two-renames"])
def test_a_crash_at_any_step_leaves_a_whole_integration_and_the_next_start_finishes(
    bundle, config, exchange
) -> None:
    """Kill a real process at every file operation; then start again."""
    crashed = 0
    for step in range(1, 400):
        shutil.rmtree(installed(config), ignore_errors=True)
        shutil.rmtree(config / install.WORK, ignore_errors=True)
        old = tree(put_old(config, bundle))
        done = subprocess.run(
            [sys.executable, "-c", CRASH, str(bundle), str(config), str(step), str(exchange)],
            cwd=ROOT / "podvoice",
            check=False,
        )
        assert done.returncode in (0, 77)
        if done.returncode == 0:
            break
        crashed += 1
        # Home Assistant may boot right now. The atomic exchange never leaves it without a whole copy;
        # without it only the instant between two renames does, and the next start repairs that.
        if installed(config).exists():
            assert tree(installed(config)) in (old, tree(bundle))
        else:
            assert not exchange
            assert tree(config / install.WORK / "old") == old
        install.install(bundle, config)
        assert tree(installed(config)) == tree(bundle)
        untouched(config)
    assert crashed >= 4
    assert done.returncode == 0


CRASH = """
import os, sys
from pathlib import Path
from gatekeeper import integration_install as install

bundle, config, step, exchange = sys.argv[1:]
left = int(step)

def crashing(function):
    def call(*args, **kwargs):
        global left
        left -= 1
        if left == 0:
            os._exit(77)
        return function(*args, **kwargs)
    return call

# Only a few file copies are counted, so the steps reach the swap quickly.
copies = install._copy_file
seen = []
def copy(source, destination):
    seen.append(source)
    return (crashing(copies) if len(seen) in (1, 20) else copies)(source, destination)
install._copy_file = copy
install._rename = crashing(install._rename)
install._remove = crashing(install._remove)
if exchange == "True":
    install._exchange = crashing(install._exchange)
else:
    install._exchange = lambda *_: False
install.install(Path(bundle), Path(config))
"""


def test_a_failed_second_rename_puts_the_old_folder_back(bundle, config, monkeypatch) -> None:
    target = put_old(config, bundle)
    before = tree(target)
    real = install._rename

    def rename(source, destination):
        if Path(source).name == "new":
            fail_with(errno.EIO)()
        real(source, destination)

    monkeypatch.setattr(install, "_exchange", lambda *_: False)
    monkeypatch.setattr(install, "_rename", rename)
    with pytest.raises(OSError):
        install.install(bundle, config)
    assert tree(target) == before
    untouched(config)


class Home:
    """Home Assistant's API as the add-on sees it: down for a while, then up."""

    def __init__(self, down: int = 0) -> None:
        self.down, self.notices = down, []

    def __call__(self, notice_id: str, title: str, message: str) -> bool:
        if self.down:
            self.down -= 1
            return False
        self.notices.append((notice_id, title, message))
        return True


def run(bundle, config, tmp_path, home, waits=None) -> int:
    marker = tmp_path / "restart-needed"
    return install.run(bundle, config, marker, home, (waits if waits is not None else []).append)


def test_an_update_asks_once_for_a_restart_in_plain_danish(bundle, config, tmp_path) -> None:
    put_old(config, bundle)
    home, waits = Home(down=3), []
    assert run(bundle, config, tmp_path, home, waits) == 0

    [(notice_id, title, message)] = home.notices
    assert notice_id == "podvoice_genstart"
    assert title == "PodVoice er opdateret"
    assert "Genstart Home Assistant for at færdiggøre opdateringen" in message
    assert len(waits) == 3  # Home Assistant was still starting

    run(bundle, config, tmp_path, home)
    assert len(home.notices) == 1


def test_a_stop_before_the_notice_got_through_is_made_up_at_the_next_start(
    bundle, config, tmp_path
) -> None:
    class Stopped(Exception):
        pass

    def stopped(_seconds):
        raise Stopped

    with pytest.raises(Stopped):
        install.run(bundle, config, tmp_path / "restart-needed", Home(down=9), stopped)
    home = Home()
    run(bundle, config, tmp_path, home)
    assert [notice[0] for notice in home.notices] == ["podvoice_genstart"]


def test_a_failure_is_told_without_stopping_the_add_on(
    bundle, config, tmp_path, monkeypatch
) -> None:
    put_old(config, bundle)
    monkeypatch.setattr(install, "_copy_file", fail_with(errno.ENOSPC))
    home = Home()
    assert run(bundle, config, tmp_path, home) == 0
    [(notice_id, _title, message)] = home.notices
    assert notice_id == "podvoice_installation"
    assert "ikke" in message and str(config) not in message

    home = Home()  # nothing was swapped, so a later start must not ask for a restart
    monkeypatch.undo()
    shutil.rmtree(installed(config))
    shutil.copytree(bundle, installed(config))
    run(bundle, config, tmp_path, home)
    assert home.notices == []


def test_the_shipped_image_carries_and_starts_the_installer() -> None:
    dockerfile = (ROOT / "podvoice" / "Dockerfile").read_text()
    assert "COPY --from=integration . /integration/podvoice/" in dockerfile
    assert "RUN python -m gatekeeper.integration_install --check" in dockerfile
    start = (ROOT / "podvoice" / "run.sh").read_text()
    assert start.index("gatekeeper.integration_install") < start.index("exec python -m gatekeeper")
    config = (ROOT / "podvoice" / "config.yaml").read_text()
    assert "map:\n  - type: homeassistant_config\n    read_only: false\n" in config
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    assert ci.count("build-contexts: integration=./custom_components/podvoice") == 2


def test_the_build_check_accepts_the_real_integration_and_refuses_an_empty_one(tmp_path) -> None:
    command = [sys.executable, "-m", "gatekeeper.integration_install", "--check"]
    for folder, code in ((SOURCE, 0), (tmp_path, 1)):
        done = subprocess.run(
            [*command, str(folder)], cwd=ROOT / "podvoice", capture_output=True, check=False
        )
        assert done.returncode == code, done.stderr
