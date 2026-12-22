import gzip
import os

import pytest

from moni.collect import host_windows, updates
from moni.metrics_model import flatten


@pytest.mark.parametrize("a,b,want", [
    ("1.0", "1.0", 0), ("1.0", "1.0-1", -1), ("1:0.1", "2.0", 1), ("1.0~rc1", "1.0", -1), ("1.0", "1.0~", 1),
    ("1.0+b1", "1.0", 1), ("2.30-1", "2.4-1", 1), ("1.0a", "1.0+", -1), ("2.42-4ubuntu2.12", "2.42-4ubuntu2.9", 1),
    ("1.2.3-1+deb12u1", "1.2.3-1", 1), ("0:1.0", "1.0", 0),
])
def test_compare_versions_like_dpkg(a, b, want):
    assert updates.compare_versions(a, b) == want


STATUS = """Package: curl
Status: install ok installed
Architecture: arm64
Version: 7.88.1-10

Package: openssl
Status: install ok installed
Architecture: arm64
Version: 3.0.11-1~deb12u2
Description: long text
 continues here: with a colon

Package: held
Status: hold ok installed
Architecture: arm64
Version: 1.0-1

Package: removed
Status: deinstall ok config-files
Architecture: arm64
Version: 1.0-1

Package: tzdata
Status: install ok installed
Architecture: all
Version: 2024a-0

Package: libfoo
Status: install ok installed
Architecture: arm64
Version: 1.0-1
"""


def release(suite, extra=""):
    return f"-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\nOrigin: Debian\nSuite: {suite}\n{extra}SHA256:\n abc 1 x\n"


def packages(*items):
    return "".join(f"Package: {p}\nArchitecture: {a}\nVersion: {v}\n\n" for p, a, v in items)


def host(tmp_path, lists: dict[str, str], status=STATUS, gz=()):
    (tmp_path / "var/lib/dpkg").mkdir(parents=True)
    (tmp_path / "var/lib/dpkg/status").write_text(status)
    d = tmp_path / "var/lib/apt/lists"
    d.mkdir(parents=True)
    (d / "partial").mkdir()
    for name, text in lists.items():
        if name in gz:
            with gzip.open(d / f"{name}.gz", "wt") as f:
                f.write(text)
        else:
            (d / name).write_text(text)
    return str(tmp_path)


MAIN = "deb.example.org_debian_dists_bookworm_"
SEC = "security.example.org_debian-security_dists_bookworm-security_"
BPO = "deb.example.org_debian_dists_bookworm-backports_"


def test_counts_pending_and_security_updates(tmp_path):
    root = host(tmp_path, {
        MAIN + "InRelease": release("stable"),
        MAIN + "main_binary-arm64_Packages": packages(("curl", "arm64", "7.88.1-10+deb12u5"), ("tzdata", "all", "2024a-0"),
                                                       ("held", "arm64", "2.0-1"), ("removed", "arm64", "2.0-1"),
                                                       ("openssl", "arm64", "3.0.11-1~deb12u2"), ("other", "arm64", "9")),
        MAIN + "main_binary-armhf_Packages": packages(("curl", "armhf", "9.0-1")),  # other architecture
        SEC + "InRelease": release("stable-security", "Label: Debian-Security\n"),
        SEC + "main_binary-arm64_Packages": packages(("openssl", "arm64", "3.0.15-1~deb12u1"),
                                                      ("curl", "arm64", "7.88.1-10+deb12u5")),
    }, gz=(SEC + "main_binary-arm64_Packages",))
    # curl: same version in main and security counts as security; openssl from security; held and removed ignored
    assert updates.count_updates(root) == {"pending": 2, "security": 2}


def test_backports_only_for_packages_installed_from_there(tmp_path):
    root = host(tmp_path, {
        MAIN + "InRelease": release("stable"),
        MAIN + "main_binary-arm64_Packages": packages(("curl", "arm64", "7.88.1-10"), ("tzdata", "all", "2024a-0")),
        BPO + "InRelease": release("stable-backports", "NotAutomatic: yes\nButAutomaticUpgrades: yes\n"),
        # curl is offered by main in its installed version: backports does not win. libfoo came from backports.
        BPO + "main_binary-arm64_Packages": packages(("curl", "arm64", "8.0-1~bpo12+1"), ("libfoo", "arm64", "1.1-1~bpo12+1")),
        "exp.example.org_dists_experimental_InRelease": release("experimental", "NotAutomatic: yes\n"),
        "exp.example.org_dists_experimental_main_binary-arm64_Packages": packages(("libfoo", "arm64", "5.0-1")),
    })
    assert updates.count_updates(root) == {"pending": 1, "security": 0}


def test_lists_in_unreadable_compression_give_no_number(tmp_path):
    root = host(tmp_path, {MAIN + "InRelease": release("stable"), MAIN + "main_binary-arm64_Packages.lz4": "x"})
    assert updates.count_updates(root) is None
    assert updates.UpdateReader(root).read() == {"pending": None, "security": None, "reboot_required": False}


def test_no_dpkg_means_nothing_reported(tmp_path):
    assert updates.UpdateReader(str(tmp_path)).read() == {"pending": None, "security": None, "reboot_required": None}
    (tmp_path / "run").mkdir()
    (tmp_path / "run/reboot-required").write_text("*** System restart required ***\n")
    assert updates.UpdateReader(str(tmp_path)).read()["reboot_required"] is True


def test_reader_counts_again_only_after_a_change(tmp_path, monkeypatch):
    root = host(tmp_path, {MAIN + "InRelease": release("stable"),
                           MAIN + "main_binary-arm64_Packages": packages(("curl", "arm64", "7.88.1-11"))})
    calls = []
    real = updates.count_updates
    monkeypatch.setattr(updates, "count_updates", lambda r: calls.append(r) or real(r))
    reader = updates.UpdateReader(root)
    assert reader.read() == {"pending": 1, "security": 0, "reboot_required": False}
    reader.read()
    assert len(calls) == 1
    status = tmp_path / "var/lib/dpkg/status"
    status.write_text(STATUS.replace("7.88.1-10", "7.88.1-11"))
    os.utime(status, ns=(1, 1))  # a different mtime, even on coarse file systems
    assert reader.read()["pending"] == 0 and len(calls) == 2


def test_windows_restart_flag():
    class Reg:
        HKEY_LOCAL_MACHINE = "HKLM"

        def __init__(self, present):
            self.present = present

        def OpenKey(self, root, path):
            if path not in self.present:
                raise FileNotFoundError(path)
            return path

        def CloseKey(self, key):
            pass

    assert host_windows.read_updates(Reg(set())) == {"pending": None, "security": None, "reboot_required": False}
    assert host_windows.read_updates(Reg({host_windows._REBOOT_KEYS[1]}))["reboot_required"] is True
    assert host_windows.read_updates(object())["reboot_required"] is None  # no registry: unknown


def test_metrics_from_the_snapshot():
    snap = {"timestamp": "2026-12-22T10:00:00Z",
            "host": {"updates": {"pending": 4, "security": 1, "reboot_required": True}}}
    got = {s.name: s.value for s in flatten(snap)}
    assert got["moni_host_updates_pending"] == 4 and got["moni_host_updates_security"] == 1
    assert got["moni_host_reboot_required"] == 1
    empty = {s.name for s in flatten({"timestamp": snap["timestamp"], "host": {"updates": {"pending": None}}})}
    assert not any(n.startswith("moni_host_updates") or n == "moni_host_reboot_required" for n in empty)
