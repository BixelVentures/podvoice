"""What Home Assistant itself does with the add-on: restart when it hangs, and back it up."""

import inspect
import re
from pathlib import Path, PurePosixPath

from aiohttp.test_utils import TestClient, TestServer

from gatekeeper import history, settings, usage
from gatekeeper.audio_trace import AudioTraceRecorder
from gatekeeper.hub import StatusHub
from gatekeeper.web import DEFAULT_PORT, create_app

MANIFEST = (Path(__file__).parents[2] / "podvoice" / "config.yaml").read_text()
# As in the Supervisor (supervisor/apps/app.py, RE_WATCHDOG).
WATCHDOG = re.compile(
    r"^(?:(?P<s_prefix>https?|tcp)|\[PROTO:(?P<t_proto>\w+)\])"
    r":\/\/\[HOST\]:(?:\[PORT:)?(?P<t_port>\d+)\]?(?P<s_suffix>.*)$"
)


async def test_home_assistant_watches_the_answer_that_only_a_hung_podvoice_fails_to_give():
    line = re.search(r'^watchdog: "(.+)"$', MANIFEST, re.MULTILINE)
    assert line is not None, "a hung PodVoice stays down until somebody restarts it"
    url = WATCHDOG.match(line.group(1))
    assert url is not None and url["s_prefix"] == "http"
    assert int(url["t_port"]) == DEFAULT_PORT
    hub = StatusHub()
    for service in ("openai", "mcp", "podconnect"):
        hub.set_service(service, "down", reason="nede")
    # Locked to Home Assistant's own panel, and everything around PodVoice is down.
    async with TestClient(TestServer(create_app(hub, {}, locked=True))) as client:
        answer = await client.get(url["s_suffix"])
        assert answer.status == 200
        assert (await answer.json())["status"] == "degraded"


def test_a_backup_holds_everything_but_the_sound_recordings():
    block = re.search(r"^backup_exclude:\n((?:  - .+\n)+)", MANIFEST, re.MULTILINE)
    assert block is not None, "every backup carries hundreds of megabytes of sound"
    patterns = [line.strip()[2:].strip('"') for line in block.group(1).splitlines()]

    def left_out(path):
        # The Supervisor matches the full path on the host, for a folder and for each file.
        host = PurePosixPath("/data/addons/data/local_podvoice", path.relative_to("/data"))
        return any(host.match(pattern) for pattern in patterns)

    traces = inspect.signature(AudioTraceRecorder).parameters["path"].default
    assert left_out(traces)
    for path in (
        history.HISTORY_PATH,
        settings.SETTINGS_PATH,
        usage.USAGE_PATH,
        Path("/data/options.json"),
    ):
        assert not left_out(path)
