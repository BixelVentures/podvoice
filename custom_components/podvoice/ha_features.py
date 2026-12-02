"""An HA entity's ``supported_features`` as a plain int.

HA writes the entity's own IntFlag (CoverEntityFeature, ClimateEntityFeature, VacuumEntityFeature, …) into the live
state's attributes: an int, but never ``type(...) is int``. Only a JSON read (the add-on's) gives a bare int, so a
rule ported from the add-on must read the features through this.
"""

from __future__ import annotations


def features(value) -> int | None:
    """The feature bits as an int, or None when HA has none (a bool is not features)."""
    return int(value) if isinstance(value, int) and not isinstance(value, bool) else None
