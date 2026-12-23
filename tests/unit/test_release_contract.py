"""Release metadata must identify one and the same deployable PodVoice version."""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import tarfile
import tomllib
from pathlib import Path
from textwrap import dedent

import pytest

from gatekeeper import __version__

ROOT = Path(__file__).parents[2]


def test_release_version_is_identical_everywhere() -> None:
    project_version = tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"]
    addon = (ROOT / "podvoice" / "config.yaml").read_text()
    match = re.search(r'^version:\s*["\']([^"\']+)["\']\s*$', addon, re.MULTILINE)

    assert match is not None
    assert project_version == match.group(1) == __version__


def test_explicit_hacs_versions_include_root_metadata_and_native_component() -> None:
    # HACS 2.0.5 fetches this exact tagged file before explicit-version install.
    # A latest-version cached manifest cannot prove an older tag is installable.
    metadata = json.loads((ROOT / "hacs.json").read_text())
    assert isinstance(metadata, dict) and metadata.get("name") == "PodVoice"
    assert metadata.get("content_in_root", False) is False
    assert metadata.get("zip_release", False) is False
    components = ROOT / "custom_components"
    packaged = sorted(
        path.name for path in components.iterdir() if (path / "manifest.json").is_file()
    )
    assert packaged == ["podvoice"]
    manifest = json.loads((components / "podvoice" / "manifest.json").read_text())
    assert manifest["domain"] == "podvoice"


def test_shipped_package_has_no_selectable_simulation_runtime() -> None:
    shipped = ROOT / "podvoice" / "gatekeeper"
    source = "\n".join(
        path.read_text() for path in shipped.rglob("*") if path.suffix in {".py", ".html"}
    ).lower()
    for forbidden in (
        "simconsole",
        "cfg.simulate",
        '"simulate"',
        "from .sim",
        "build_sim_sessions",
        "run_driver",
    ):
        assert forbidden not in source
    assert not (shipped / "sim.py").exists()
    assert (ROOT / "tests" / "fakes" / "legacy_sim.py").exists()


def test_agent_entry_is_one_short_page() -> None:
    agents = (ROOT / "AGENTS.md").read_text()
    assert "AGENTS.md" in (ROOT / "CLAUDE.md").read_text()
    assert len(agents.splitlines()) <= 120
    for target in re.findall(r"\]\(([^)#]+)(?:#[^)]*)?\)", agents):
        if "://" not in target:
            assert (ROOT / target).exists(), target


@pytest.mark.parametrize(
    "inspect_status,inspect_output,addon_changed,event,expected_status,required",
    [
        (0, "Digest: sha256:existing", "true", "push", 1, None),
        (0, "Digest: sha256:existing", "false", "workflow_dispatch", 1, None),
        (0, "Digest: sha256:existing", "false", "push", 0, "false"),
        (1, "ERROR: manifest unknown", "false", "push", 0, "true"),
        (
            1,
            "ERROR: ghcr.io/bixelventures/aarch64-addon-podvoice:2.0.22: not found",
            "false",
            "push",
            0,
            "true",
        ),
        (1, "ERROR: unauthorized: authentication required", "false", "push", 1, None),
        (1, "ERROR: docker-credential-helper not found", "false", "push", 1, None),
        (2, "ERROR: registry connection timed out", "false", "push", 2, None),
    ],
    ids=[
        "existing-package-change-refused",
        "existing-manual-dispatch-refused",
        "existing-test-only-change-skipped",
        "missing-manifest-recovered",
        "missing-exact-image-recovered",
        "authentication-fails-closed",
        "missing-helper-fails-closed",
        "network-fails-closed",
    ],
)
def test_release_inspection_executes_actual_shell_and_preserves_immutability(
    tmp_path, inspect_status, inspect_output, addon_changed, event, expected_status, required
) -> None:
    publisher = (ROOT / ".github/workflows/ci.yml").read_text().split("  publish-addon:\n", 1)[1]
    guard = publisher.split("      - name: Inspect immutable release version\n", 1)[1].split(
        "\n      - ", 1
    )[0]
    script = dedent(guard.split("        run: |\n", 1)[1])
    docker = tmp_path / "docker"
    docker.write_text(
        "#!/bin/bash\n"
        '[ "$*" == "buildx imagetools inspect ghcr.io/bixelventures/aarch64-addon-podvoice:2.0.22" ] || exit 99\n'
        'printf "%s\\n" "$STUB_INSPECT_OUTPUT"\n'
        'exit "$STUB_INSPECT_STATUS"\n'
    )
    docker.chmod(0o755)
    output = tmp_path / "github-output"
    result = subprocess.run(
        ["bash", "--noprofile", "--norc", "-e", "-o", "pipefail", "-c", script],
        env={
            **os.environ,
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_OUTPUT": str(output),
            "RELEASE_VERSION": "2.0.22",
            "ADDON_CHANGED": addon_changed,
            "RELEASE_EVENT": event,
            "STUB_INSPECT_OUTPUT": inspect_output,
            "STUB_INSPECT_STATUS": str(inspect_status),
        },
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    assert result.returncode == expected_status, result.stderr
    assert (output.read_text() if output.exists() else "") == (
        f"required={required}\n" if required is not None else ""
    )


def test_publisher_runs_only_on_main_after_the_fast_checks() -> None:
    publisher = (ROOT / ".github/workflows/ci.yml").read_text().split("  publish-addon:\n", 1)[1]
    header, *steps = publisher.split("\n      - ")
    # The fast path (owner, 30 Nov): the browser journeys run in journeys.yml and never hold a release back.
    assert "needs: [python, ui, ha-framework]" in header
    assert "github.ref == 'refs/heads/main'" in header
    assert "always()" not in header
    for step in steps:
        if (
            "id: artifact\n" in step
            or "id: publish\n" in step
            or step.startswith("name: Record published digest\n")
        ):
            assert "if: steps.release.outputs.required == 'true'" in step


def test_browser_journeys_run_beside_ci_not_in_it() -> None:
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    journeys = (ROOT / ".github/workflows/journeys.yml").read_text()
    assert "\n  journeys:\n" not in ci
    assert "\n  journeys:\n" in journeys and "name: Journeys" in journeys


def test_a_red_panel_check_hides_none_of_the_others() -> None:
    # 17-23 Dec: the size budget was red every night, so the edges and the pictures were never looked at.
    journeys = (ROOT / ".github/workflows/journeys.yml").read_text()
    checks = {
        step.split("run: node ", 1)[1].split("\n", 1)[0]: step
        for step in journeys.split("\n      - ")
        if "run: node tests/browser/ha_panel_" in step
    }
    assert sorted(checks) == [
        f"tests/browser/ha_panel_{name}.cjs" for name in ("edges", "perf", "screens")
    ]
    for step in checks.values():
        assert "if: ${{ !cancelled() && steps.webkit.outcome == 'success' }}" in step
        assert "continue-on-error" not in step


def test_a_home_can_fetch_the_repository() -> None:
    """Home Assistant refuses a repository archive that unpacks to more than 100 MB (23 December 2026)."""
    archive = subprocess.run(
        ["git", "archive", "HEAD"], cwd=ROOT, check=True, capture_output=True
    ).stdout
    with tarfile.open(fileobj=io.BytesIO(archive)) as contents:
        files = {member.name: member.size for member in contents}
    assert sum(files.values()) < 50_000_000
    assert {"hacs.json", "README.md", "custom_components/podvoice/manifest.json"} <= files.keys()
