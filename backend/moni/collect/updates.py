"""Pending package updates and "restart required" on Debian-based hosts, read from files only.

moni never runs apt or dpkg: the agent compares the installed versions (/var/lib/dpkg/status) with the package
lists apt downloaded at its last `apt update` (/var/lib/apt/lists). The count is therefore as fresh as those lists;
Debian and Ubuntu refresh them daily with apt-daily.timer. No function ever raises.
"""
import gzip
import logging
import os
import re
import threading

log = logging.getLogger(__name__)

DPKG_STATUS = "var/lib/dpkg/status"
APT_LISTS = "var/lib/apt/lists"
REBOOT_FLAG = "run/reboot-required"

# ---- Debian version comparison (deb-version(7), same order as dpkg --compare-versions) ----

_EPOCH = re.compile(r"^(\d+):")


def _split(v: str) -> tuple[int, str, str]:
    m = _EPOCH.match(v)
    epoch = int(m.group(1)) if m else 0
    rest = v[m.end():] if m else v
    upstream, _, revision = rest.rpartition("-") if "-" in rest else (rest, "", "0")
    return epoch, upstream, revision or "0"


def _order(c: str) -> int:
    if c == "~":
        return -1
    if c.isalpha():
        return ord(c)
    return ord(c) + 256  # other characters sort after letters


def _part(a: str, b: str) -> int:
    i = j = 0
    while i < len(a) or j < len(b):
        # non-digit prefix, character by character; "~" sorts before everything, even the end
        while (i < len(a) and not a[i].isdigit()) or (j < len(b) and not b[j].isdigit()):
            ca = _order(a[i]) if i < len(a) and not a[i].isdigit() else 0
            cb = _order(b[j]) if j < len(b) and not b[j].isdigit() else 0
            if ca != cb:
                return -1 if ca < cb else 1
            i, j = i + 1, j + 1
        si = i
        while i < len(a) and a[i].isdigit():
            i += 1
        sj = j
        while j < len(b) and b[j].isdigit():
            j += 1
        na, nb = int(a[si:i] or 0), int(b[sj:j] or 0)
        if na != nb:
            return -1 if na < nb else 1
    return 0


def compare_versions(a: str, b: str) -> int:
    """-1, 0 or 1 like dpkg --compare-versions."""
    ea, ua, ra = _split(a)
    eb, ub, rb = _split(b)
    if ea != eb:
        return -1 if ea < eb else 1
    return _part(ua, ub) or _part(ra, rb)


# ---- Reading the files ----

def _stanzas(lines, fields: tuple[str, ...]):
    """Yields one dict per paragraph with only the wanted fields (Package lists are large, keep little)."""
    cur: dict[str, str] = {}
    for raw in lines:
        line = raw.rstrip("\n")
        if not line:
            if cur:
                yield cur
                cur = {}
            continue
        if line[0] in " \t":
            continue
        key, sep, val = line.partition(":")
        if sep and key in fields:
            cur[key] = val.strip()
    if cur:
        yield cur


def read_installed(path: str) -> dict[tuple[str, str], str] | None:
    """(package, architecture) -> version of the installed packages, without held ones (apt-mark hold)."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            out = {}
            for s in _stanzas(f, ("Package", "Status", "Version", "Architecture")):
                status = s.get("Status", "").split()
                if len(status) == 3 and status[0] == "install" and status[2] == "installed" and "Version" in s:
                    out[(s.get("Package", ""), s.get("Architecture", ""))] = s["Version"]
            return out
    except OSError as e:
        log.debug("Reading %s failed: %s", path, e)
        return None


def _release_info(path: str) -> dict[str, str]:
    """Header fields of an (In)Release file; the PGP armour of InRelease is skipped."""
    out: dict[str, str] = {}
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                if line.startswith(("-----BEGIN PGP SIGNED", "Hash:")):
                    continue
                if line[:1] in (" ", "\t") or line.startswith(("MD5Sum", "SHA1", "SHA256", "SHA512", "-----")):
                    if out:
                        break
                    continue
                key, sep, val = line.partition(":")
                if sep:
                    out[key] = val.strip()
    except OSError:
        pass
    return out


def _priority(info: dict[str, str]) -> int:
    """apt's default pin priority of a source (apt_preferences(5)): 500 normally, 100 for backports
    (NotAutomatic + ButAutomaticUpgrades), 1 for experimental (NotAutomatic only)."""
    if info.get("NotAutomatic", "no") != "yes":
        return 500
    return 100 if info.get("ButAutomaticUpgrades", "no") == "yes" else 1


def _sources(lists: str) -> list[tuple[str, bool, int]] | None:
    """(Packages file, is security, priority) per downloaded list. None if a list is stored in a compression moni
    cannot read (lz4, xz, zstd: apt's Acquire::GzipIndexes / container images); a count from the other lists would
    be too low."""
    try:
        names = sorted(e.name for e in os.scandir(lists) if e.is_file())
    except OSError:
        return []
    if any("_Packages." in n and not n.endswith("_Packages.gz") for n in names):
        return None
    releases = {}
    for n in names:
        if n.endswith(("_InRelease", "_Release")):
            releases[n.rsplit("_", 1)[0] + "_"] = _release_info(os.path.join(lists, n))
    out = []
    for n in names:
        if not (n.endswith("_Packages") or n.endswith("_Packages.gz")):
            continue
        prefix = max((p for p in releases if n.startswith(p)), key=len, default=None)
        info = releases.get(prefix, {}) if prefix else {}
        security = "security" in (info.get("Suite", "") + info.get("Codename", "") + info.get("Label", "")).lower() \
            or "security" in n
        out.append((os.path.join(lists, n), security, _priority(info)))
    return out


def _candidates(path: str, wanted: dict[tuple[str, str], str]):
    opener = gzip.open if path.endswith(".gz") else open
    try:
        with opener(path, "rt", encoding="utf-8", errors="replace") as f:
            for s in _stanzas(f, ("Package", "Version", "Architecture")):
                key = (s.get("Package", ""), s.get("Architecture", ""))
                if key in wanted and "Version" in s:
                    yield key, s["Version"]
    except (OSError, EOFError) as e:
        log.debug("Reading %s failed: %s", path, e)


def count_updates(root: str) -> dict | None:
    """{"pending": n, "security": n} or None without dpkg/apt (not a Debian-based host) or unreadable lists.

    Picks the candidate like apt without /etc/apt/preferences: the highest priority wins, then the highest version.
    The installed version counts with priority 100, or with the priority of a source that still offers it."""
    installed = read_installed(os.path.join(root, DPKG_STATUS))
    if installed is None:
        return None
    sources = _sources(os.path.join(root, APT_LISTS))
    if sources is None:
        return None
    offers: dict[tuple[str, str], dict[str, tuple[int, bool]]] = {}  # package -> version -> (priority, security)
    for path, security, prio in sources:
        for key, version in _candidates(path, installed):
            seen = offers.setdefault(key, {}).get(version, (0, False))
            offers[key][version] = (max(seen[0], prio), seen[1] or security)
    pending = security_n = 0
    for key, versions in offers.items():
        current = installed[key]
        best_v, (best_p, best_s) = current, (max(100, versions.get(current, (0, False))[0]), False)
        for v, (p, sec) in versions.items():
            if p > best_p or (p == best_p and compare_versions(v, best_v) > 0):
                best_v, best_p, best_s = v, p, sec
        if compare_versions(best_v, current) > 0:
            pending += 1
            security_n += best_s
    return {"pending": pending, "security": security_n}


def _signature(root: str) -> tuple | None:
    """Changes after apt update and after every installation; cheap enough for every cycle."""
    parts = []
    for p in (os.path.join(root, DPKG_STATUS), os.path.join(root, APT_LISTS)):
        try:
            st = os.stat(p)
        except OSError:
            return None
        parts.append((st.st_mtime_ns, st.st_size))
    try:
        parts.extend(sorted((e.name, e.stat().st_mtime_ns) for e in os.scandir(os.path.join(root, APT_LISTS))
                            if e.is_file()))
    except OSError:
        return None
    return tuple(parts)


class UpdateReader:
    """Counts again only when dpkg or apt changed something: reading the lists takes a few seconds on a Pi."""

    def __init__(self, root: str):
        self._root = root
        self._lock = threading.Lock()
        self._sig: tuple | None = None
        self._last: dict | None = None

    def read(self) -> dict:
        reboot = os.path.exists(os.path.join(self._root, REBOOT_FLAG))
        debian = os.path.exists(os.path.join(self._root, DPKG_STATUS))
        with self._lock:
            sig = _signature(self._root)
            if sig is None:
                self._sig, self._last = None, None
            elif sig != self._sig:
                try:
                    self._last = count_updates(self._root)
                except Exception:  # never let an odd list break the measurement
                    log.warning("Counting package updates failed", exc_info=True)
                    self._last = None
                self._sig = sig
            counts = self._last
        return {"pending": counts["pending"] if counts else None,
                "security": counts["security"] if counts else None,
                # without dpkg (Alpine, Fedora …) the flag file is unknown, not "no restart needed"
                "reboot_required": True if reboot else (False if debian else None)}
