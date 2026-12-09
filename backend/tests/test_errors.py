"""Stable error codes in problem details: snake_case and documented."""
import re
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "moni"
DOCS = Path(__file__).resolve().parents[2] / "docs" / "api.md"
_CODE = re.compile(r'ApiProblem\(\s*\d+,\s*"([^"]*)"|code="([^"]*)"')


def _codes() -> set[str]:
    return {a or b for f in SRC.rglob("*.py") for a, b in _CODE.findall(f.read_text(encoding="utf-8"))}


def test_all_codes_unique_snake_case():
    codes = _codes()
    assert {"pairing_token_invalid", "sign_in_failed", "rate_limited", "invalid_parameters", "internal_error",
            "body_too_large", "not_ready"} <= codes
    docs = DOCS.read_text(encoding="utf-8")
    for c in codes:
        assert re.fullmatch(r"[a-z][a-z0-9_]*", c), c
        assert docs.count(f"`{c}`") == 1, c  # exactly one row in the table
