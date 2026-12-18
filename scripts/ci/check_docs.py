#!/usr/bin/env python3
"""Documentation check: check_docs.py

Exit 0 if
  (a) every relative link in README.md, SECURITY.md, CONTRIBUTING.md, docs/*.md and local/*.md points to an existing
      file and an anchor (#heading) to a heading of the target page, and
  (b) every variable MONI_* that occurs in compose.*.yaml or backend/moni/config.py is listed in
      docs/installation.md, and
  (c) none of these pages names a fixed moni image version (ghcr.io/anonym-rgath/moni-…:1.2.3); they use
      <VERSION>, so the pages do not go stale with every release, and
  (d) every variable MONI_* these pages name exists in the code (compose.*.yaml, .env.example, backend/moni,
      windows/*.ps1), so a renamed or invented variable does not linger in the documentation. A name followed by
      `*` (MONI_RETENTION_*) is a family and is not checked.
Otherwise exit 1 with the list of errors. Code blocks and inline code are not checked for links.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
_FENCE = re.compile(r"^\s*(```|~~~)")
_LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+\"[^\"]*\")?\)")
_VAR = re.compile(r"\bMONI_[A-Z0-9_]*[A-Z0-9]")


def _prose(text: str) -> list[str]:
    """Lines outside code blocks, inline code removed."""
    out, fenced = [], False
    for line in text.splitlines():
        if _FENCE.match(line):
            fenced = not fenced
        elif not fenced:
            out.append(re.sub(r"`[^`]*`", "", line))
    return out


def slug(heading: str) -> str:
    """GitHub anchor: lower case, punctuation removed (umlauts, digits, _ and - stay), spaces to -."""
    h = re.sub(r"`([^`]*)`", r"\1", heading.strip().lower())
    return re.sub(r"[^\w\- ]", "", h).replace(" ", "-")


def anchors(path: Path) -> set[str]:
    seen: dict[str, int] = {}
    out = set()
    fenced = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if _FENCE.match(line):
            fenced = not fenced
        m = None if fenced else re.match(r"#{1,6}\s+(.*?)\s*#*\s*$", line)
        if m:
            s = slug(m.group(1))
            n = seen.get(s, 0)
            seen[s] = n + 1
            out.add(s if n == 0 else f"{s}-{n}")
    return out


def doc_files(root: Path) -> list[Path]:
    names = [root / n for n in ("README.md", "SECURITY.md", "CONTRIBUTING.md")]
    pages = names + sorted((root / "docs").glob("*.md")) + sorted((root / "local").glob("*.md"))
    return [p for p in pages if p.exists()]


def check_links(root: Path) -> list[str]:
    errors = []
    for f in doc_files(root):
        rel = f.relative_to(root)
        for line in _prose(f.read_text(encoding="utf-8")):
            for target in _LINK.findall(line):
                if re.match(r"[a-z][a-z0-9+.-]*:", target, re.I):  # http:, https:, mailto: ...
                    continue
                path, _, anchor = target.partition("#")
                dest = (f.parent / path).resolve() if path else f
                if not dest.exists():
                    errors.append(f"{rel}: link {target} points to no existing file")
                elif anchor and dest.suffix == ".md" and anchor not in anchors(dest):
                    errors.append(f"{rel}: link {target}: heading #{anchor} missing")
    return errors


def check_vars(root: Path) -> list[str]:
    found = set()
    for f in [*root.glob("compose.*.yaml"), root / "backend/moni/config.py"]:
        found |= set(_VAR.findall(f.read_text(encoding="utf-8")))
    doc = (root / "docs/installation.md").read_text(encoding="utf-8")
    return [f"docs/installation.md: variable {v} is missing" for v in sorted(found) if v not in set(_VAR.findall(doc))]


_KNOWN = ("compose.*.yaml", ".env.example", "backend/moni/**/*.py", "windows/*.ps1")
_DOC_VAR = re.compile(r"\bMONI_[A-Z0-9_]*[A-Z0-9](?![A-Z0-9_]*\*)")


def check_known_vars(root: Path) -> list[str]:
    known = set()
    for pattern in _KNOWN:
        for f in root.glob(pattern):
            known |= set(_VAR.findall(f.read_text(encoding="utf-8")))
    return [f"{f.relative_to(root)}:{n}: variable {v} does not exist in the code"
            for f in doc_files(root) for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1)
            for v in sorted(set(_DOC_VAR.findall(line)) - known)]


_IMAGE = re.compile(r"ghcr\.io/anonym-rgath/moni-(?:agent|manager):v?\d")


def check_image_versions(root: Path) -> list[str]:
    return [f"{f.relative_to(root)}:{n}: fixed image version, use <VERSION>"
            for f in doc_files(root) for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1)
            if _IMAGE.search(line)]


def main(root: Path = ROOT) -> int:
    errors = check_links(root) + check_vars(root) + check_known_vars(root) + check_image_versions(root)
    for e in errors:
        print(e)
    if not errors:
        print("OK documentation")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
