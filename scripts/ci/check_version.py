#!/usr/bin/env python3
"""Version check (D1): check_version.py [TAG]

Reads the version from backend/moni/__init__.py, frontend/package.json and -lock.json (both places), the first "## ["
versioned section of CHANGELOG.md and the image defaults in compose.agent.yaml and compose.manager.yaml.
A "## [Unreleased]" section on top collects changes between releases (every PR adds its entry there); it is
skipped without TAG, and with TAG it is an error: the release PR renames it to the version. Exit 0 if all are equal, otherwise exit 1 with the list of differences.

With TAG (e.g. v3.0.0): TAG == "v" + version, exactly. Pre-releases are therefore also in
all sources (v3.0.0-rc.1 -> "3.0.0-rc.1"); the release workflow then publishes them (D2) only with
their own tag and without latest. Without TAG the version from __init__.py is the target.
With TAG the CHANGELOG heading must no longer say "unreleased" (enter the date);
without TAG (pull requests) it is allowed.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SEMVER = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?")


def _first(pattern: str, path: str, flags: int = 0) -> str | None:
    m = re.search(pattern, (ROOT / path).read_text(encoding="utf-8"), flags)
    return m.group(1) if m else None


def sources() -> dict[str, str | None]:
    pkg = json.loads((ROOT / "frontend/package.json").read_text(encoding="utf-8"))
    lock = json.loads((ROOT / "frontend/package-lock.json").read_text(encoding="utf-8"))
    return {
        "moni/__init__.py": _first(r'__version__\s*=\s*"([^"]+)"', "backend/moni/__init__.py"),
        "frontend/package.json": pkg.get("version"),
        "frontend/package-lock.json (version)": lock.get("version"),
        "frontend/package-lock.json (packages[\"\"])": lock.get("packages", {}).get("", {}).get("version"),
        "CHANGELOG.md": _first(r"^## \[(?!Unreleased\])([^\]]+)\]", "CHANGELOG.md", re.M),
        "compose.agent.yaml": _first(r"\$\{MONI_AGENT_IMAGE:-ghcr\.io/anonym-rgath/moni-agent:([^}]+)\}", "compose.agent.yaml"),
        "compose.manager.yaml": _first(r"\$\{MONI_MANAGER_IMAGE:-ghcr\.io/anonym-rgath/moni-manager:([^}]+)\}", "compose.manager.yaml"),
    }


def main(argv: list[str]) -> int:
    if len(argv) > 1:
        print("Usage: check_version.py [TAG]")
        return 2
    found = sources()
    errors: list[str] = []
    if argv:
        if not argv[0].startswith("v"):
            print(f"ERROR: tag {argv[0]!r} does not start with 'v'")
            return 1
        expected = argv[0][1:]
        if not SEMVER.fullmatch(expected):
            errors.append(f"tag {argv[0]!r} is not a version vX.Y.Z[-suffix]")
    else:
        expected = found["moni/__init__.py"] or ""
    if argv:
        heading = _first(r"^(## \[[^\]]+\][^\n]*)", "CHANGELOG.md", re.M) or ""
        if heading.startswith("## [Unreleased]"):
            errors.append("CHANGELOG.md: [Unreleased] is still on top, rename it to the version before tagging")
        elif "unreleased" in heading.lower():
            errors.append(f"CHANGELOG.md: section is still unreleased ({heading!r}), enter the date before tagging")
    for name, value in found.items():
        if value != expected:
            errors.append(f"{name}: {value!r}, expected {expected!r}")
    for e in errors:
        print("ERROR:", e)
    if not errors:
        print(f"OK: all sources carry {expected}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
