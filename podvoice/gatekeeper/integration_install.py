"""Put the integration this image carries into Home Assistant's ``custom_components``.

The add-on and its integration are one release: updating the add-on is the only step. The routine
runs beside the add-on at every start, in its own process, so it can never delay or stop the voice
assistant. It touches nothing but ``custom_components/podvoice`` and its own work folder, swaps in
only a complete copy that has been read back, keeps a newer integration, and never restarts Home
Assistant: it asks for that in a normal notification.

PodConnect has the same routine in Go (``podconnect/manager/integration_install.go``).
"""

from __future__ import annotations

import ctypes
import errno
import hashlib
import json
import logging
import os
import platform
import re
import shutil
import sys
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

_LOGGER = logging.getLogger("podvoice.integration")

DOMAIN = "podvoice"
BUNDLE = Path("/integration/podvoice")
CONFIG = Path("/homeassistant")
MARKER = Path("/data/integration-restart-needed")
# On the same file system as custom_components, but outside it: Home Assistant loads every folder in there.
WORK = ".podvoice-integration"
NOTIFY_URL = "http://supervisor/core/api/services/persistent_notification/create"
# Home Assistant may be starting too: ask for about 15 minutes.
NOTIFY_ATTEMPTS = 45
NOTIFY_PAUSE_SECONDS = 20

_VERSION = re.compile(r"(\d+)\.(\d+)\.(\d+)\Z")
_RENAMEAT2 = {"aarch64": 276, "x86_64": 316}
_AT_FDCWD = -100
_RENAME_EXCHANGE = 2

RESTART = (
    "podvoice_genstart",
    "PodVoice er opdateret",
    "Genstart Home Assistant for at færdiggøre opdateringen: "
    "[Indstillinger → System](/config/system) → tænd/sluk-ikonet øverst til højre → Genstart Home Assistant.",
)
FAILED = (
    "podvoice_installation",
    "PodVoice er kun delvist opdateret",
    "Delen inde i Home Assistant kunne ikke opdateres, fordi {reason}. Den hidtidige version kører videre. "
    "Genstart PodVoice for at prøve igen.",
)


class InstallError(RuntimeError):
    """The copy is not whole, or the folder is not ours to replace."""


@dataclass(frozen=True)
class Result:
    outcome: str  # installed, updated, current, newer_kept or no_config
    version: str
    previous: str | None = None

    @property
    def restart_needed(self) -> bool:
        return self.outcome in ("installed", "updated")


def _files(folder: Path) -> list[Path]:
    """Every file except the bytecode Home Assistant writes while it runs."""
    return sorted(
        path
        for path in folder.rglob("*")
        if path.is_file() and "__pycache__" not in path.relative_to(folder).parts
    )


def _digest(folder: Path) -> str:
    digest = hashlib.sha256()
    for path in _files(folder):
        digest.update(path.relative_to(folder).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def _manifest(folder: Path) -> dict:
    """The integration's manifest; empty when it is missing or damaged."""
    try:
        value = json.loads((folder / "manifest.json").read_bytes())
    except (FileNotFoundError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def _order(version: object) -> tuple[int, ...] | None:
    match = _VERSION.match(version) if isinstance(version, str) else None
    return tuple(int(part) for part in match.groups()) if match else None


def check(bundle: Path) -> str:
    """The version of a complete bundle."""
    manifest = _manifest(bundle)
    version = manifest.get("version")
    if (
        manifest.get("domain") != DOMAIN
        or _order(version) is None
        or not (bundle / "__init__.py").is_file()
    ):
        raise InstallError("the image carries no complete integration")
    return str(version)


def _copy_file(source: Path, destination: Path) -> None:
    shutil.copyfile(source, destination)


def _rename(source: Path, destination: Path) -> None:
    os.rename(source, destination)


def _remove(folder: Path) -> None:
    if folder.exists():
        shutil.rmtree(folder)


def _exchange(one: Path, other: Path) -> bool:
    """Swap two folders in one step (Linux renameat2); False when the system cannot."""
    number = _RENAMEAT2.get(platform.machine())
    if number is None:
        return False
    libc = ctypes.CDLL(None, use_errno=True)
    done = libc.syscall(
        ctypes.c_long(number),
        ctypes.c_int(_AT_FDCWD),
        ctypes.c_char_p(os.fsencode(one)),
        ctypes.c_int(_AT_FDCWD),
        ctypes.c_char_p(os.fsencode(other)),
        ctypes.c_uint(_RENAME_EXCHANGE),
    )
    if done == 0:
        return True
    code = ctypes.get_errno()
    if code in (errno.ENOSYS, errno.EINVAL, errno.EPERM):
        return False
    raise OSError(code, os.strerror(code))


def _sync(path: Path) -> None:
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _copy(bundle: Path, folder: Path) -> None:
    """Copy and flush every file, so a power cut after the swap cannot leave empty files."""
    folder.mkdir(parents=True)
    for source in _files(bundle):
        destination = folder / source.relative_to(bundle)
        destination.parent.mkdir(parents=True, exist_ok=True)
        _copy_file(source, destination)
        _sync(destination)
    for path in (*(path for path in folder.rglob("*") if path.is_dir()), folder):
        _sync(path)


def _swap(new: Path, target: Path, old: Path) -> None:
    if not target.exists():
        _rename(new, target)
    elif not _exchange(new, target):
        _rename(target, old)
        try:
            _rename(new, target)
        except OSError:
            _rename(old, target)
            raise
    _sync(target.parent)


def install(bundle: Path, config: Path, before_swap: Callable[[], None] = lambda: None) -> Result:
    """Make the home's integration the one in the bundle; raise without having changed it."""
    version = check(bundle)
    if not config.is_dir():
        return Result("no_config", version)
    target = config / "custom_components" / DOMAIN
    work = config / WORK
    if target.is_symlink():
        raise InstallError("the integration folder is a link")
    if not target.exists() and (work / "old").is_dir():
        _rename(work / "old", target)  # the previous start stopped between two renames
    _remove(work)

    previous = None
    if target.exists():
        manifest = _manifest(target)
        if manifest.get("domain", DOMAIN) != DOMAIN:
            raise InstallError("the integration folder belongs to something else")
        order = _order(manifest.get("version"))
        previous = str(manifest["version"]) if order else None
        if order and order > (_order(version) or ()):
            return Result("newer_kept", version, previous)
        if _digest(target) == _digest(bundle):
            return Result("current", version, previous)
    outcome = "updated" if target.exists() else "installed"
    try:
        _copy(bundle, work / "new")
        if _digest(work / "new") != _digest(bundle):
            raise InstallError("the copy does not match the image")
        target.parent.mkdir(exist_ok=True)
        before_swap()
        _swap(work / "new", target, work / "old")
    finally:
        if target.exists():
            _remove(work)
    return Result(outcome, version, previous)


def _reason(error: Exception) -> str:
    code = error.errno if isinstance(error, OSError) else None
    if code == errno.ENOSPC:
        return "der ikke er plads nok på Home Assistant"
    if code in (errno.EROFS, errno.EACCES, errno.EPERM):
        return "mappen ikke kan skrives"
    return "filerne ikke kunne kopieres helt"


def _notify(notice_id: str, title: str, message: str) -> bool:
    """Create the notification; the same id replaces an earlier one, and a restart clears it."""
    body = {"notification_id": notice_id, "title": title, "message": message}
    request = urllib.request.Request(
        NOTIFY_URL,
        data=json.dumps(body).encode(),
        headers={
            "Authorization": f"Bearer {os.environ.get('SUPERVISOR_TOKEN', '')}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return bool(response.status == 200)
    except OSError:
        return False


def run(
    bundle: Path,
    config: Path,
    marker: Path,
    notify: Callable[[str, str, str], bool],
    sleep: Callable[[float], None],
) -> int:
    """Install, then tell the owner. The marker survives a stop before the notice got through."""
    try:
        result = install(bundle, config, before_swap=marker.touch)
    except (InstallError, OSError) as error:
        marker.unlink(missing_ok=True)
        _LOGGER.error("Integration not installed: %s", error)
        notice_id, title, message = FAILED
        notice = (notice_id, title, message.format(reason=_reason(error)))
    else:
        _LOGGER.info(
            "Integration %s: %s (before: %s)", result.version, result.outcome, result.previous
        )
        if result.outcome in ("newer_kept", "no_config"):
            marker.unlink(missing_ok=True)
        if not marker.exists():
            return 0
        notice = RESTART
    for attempt in range(NOTIFY_ATTEMPTS):
        if attempt:
            sleep(NOTIFY_PAUSE_SECONDS)
        if notify(*notice):
            marker.unlink(missing_ok=True)
            return 0
    _LOGGER.warning("Home Assistant could not be told: %s", notice[2])
    return 0


def main(arguments: list[str]) -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    if arguments[:1] == ["--check"]:
        try:
            print(check(Path(arguments[1]) if arguments[1:] else BUNDLE))
        except InstallError as error:
            print(error, file=sys.stderr)
            return 1
        return 0
    return run(BUNDLE, CONFIG, MARKER, _notify, time.sleep)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
