"""Moni version numbers (X.Y.Z or X.Y.Z-rc.N), shared by manager and agent."""
import re

# Bounded components: the other side reports its version, and an absurd one must count as unknown, not raise.
_VERSION = re.compile(r"(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-rc\.(\d{1,9}))?")


def parse(version: str | None) -> tuple[int, int, int, float] | None:
    """3.1.0-rc.2 -> (3, 1, 0, 2); a final version sorts after its release candidates. None if not readable."""
    m = _VERSION.fullmatch(version or "")
    if m is None:
        return None
    return int(m[1]), int(m[2]), int(m[3]), float(m[4]) if m[4] is not None else float("inf")


def older(a: str | None, b: str | None) -> bool | None:
    """True if a is older than b; None if either is unknown (e.g. a development build)."""
    pa, pb = parse(a), parse(b)
    if pa is None or pb is None:
        return None
    return pa < pb
