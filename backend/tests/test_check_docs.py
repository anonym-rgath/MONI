import importlib.util
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("check_docs", REPO / "scripts" / "ci" / "check_docs.py")
check_docs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_docs)


def _repo(tmp_path, readme="# moni\n", install="MONI_A MONI_B\n"):
    (tmp_path / "docs").mkdir()
    (tmp_path / "backend/moni").mkdir(parents=True)
    (tmp_path / "README.md").write_text(readme, encoding="utf-8")
    (tmp_path / "docs/installation.md").write_text(install, encoding="utf-8")
    (tmp_path / "compose.x.yaml").write_text("- MONI_A=${MONI_A:-1}\n", encoding="utf-8")
    (tmp_path / "backend/moni/config.py").write_text('g("MONI_B", "x")\n', encoding="utf-8")
    return tmp_path


def test_clean_repo_passes(tmp_path, capsys):
    root = _repo(tmp_path, "# moni\n[a](docs/installation.md) [b](https://example.org/x) [c](#moni)\n")
    assert check_docs.main(root) == 0


def test_broken_link_fails(tmp_path, capsys):
    root = _repo(tmp_path, "[a](docs/doesnotexist.md)\n")
    assert check_docs.main(root) == 1
    assert "doesnotexist.md" in capsys.readouterr().out


def test_broken_anchor_fails(tmp_path, capsys):
    root = _repo(tmp_path, "[a](docs/installation.md#nope)\n")
    assert check_docs.main(root) == 1
    assert "#nope" in capsys.readouterr().out


def test_links_in_code_are_ignored(tmp_path):
    root = _repo(tmp_path, "```\n[a](broken.md)\n```\n`[b](broken2.md)`\n")
    assert check_docs.main(root) == 0


def test_missing_variable_fails(tmp_path, capsys):
    root = _repo(tmp_path, install="MONI_A\n")
    assert check_docs.main(root) == 1
    assert "MONI_B" in capsys.readouterr().out


def test_slug_rules_match_github():
    assert check_docs.slug("Größe & Zähler (neu): `MONI_TLS`") == "größe--zähler-neu-moni_tls"
    assert check_docs.slug("Schritt 1 – Start") == "schritt-1--start"


def test_duplicate_headings_get_suffix(tmp_path):
    p = tmp_path / "a.md"
    p.write_text("# Foo\n## Foo\n```\n# not\n```\n", encoding="utf-8")
    assert check_docs.anchors(p) == {"foo", "foo-1"}


def test_real_repo_docs_are_consistent(capsys):
    assert check_docs.main() == 0, capsys.readouterr().out


def test_fixed_image_version_fails(tmp_path, capsys):
    root = _repo(tmp_path, "```\ndocker run ghcr.io/anonym-rgath/moni-manager:3.0.0 x\n```\n")
    assert check_docs.main(root) == 1
    assert "README.md:2: fixed image version" in capsys.readouterr().out


def test_fixed_image_version_in_local_setup_fails(tmp_path, capsys):
    root = _repo(tmp_path)
    (root / "local").mkdir()
    (root / "local/README.md").write_text("docker run ghcr.io/anonym-rgath/moni-manager:2.0.2 x\n", encoding="utf-8")
    assert check_docs.main(root) == 1
    assert "local/README.md:1: fixed image version" in capsys.readouterr().out


def test_image_version_placeholder_passes(tmp_path):
    root = _repo(tmp_path, "`ghcr.io/anonym-rgath/moni-agent:<VERSION>`\n")
    assert check_docs.main(root) == 0


def test_unknown_variable_in_docs_fails(tmp_path, capsys):
    root = _repo(tmp_path, "Set `MONI_GONE` in `.env`.\n")
    assert check_docs.main(root) == 1
    assert "README.md:1: variable MONI_GONE does not exist in the code" in capsys.readouterr().out


def test_variable_family_and_code_variables_pass(tmp_path):
    root = _repo(tmp_path, "`MONI_A_*` and `MONI_B`\n```\nMONI_A=1\n```\n")
    (root / "backend/moni/agent").mkdir()
    (root / "backend/moni/agent/x.py").write_text('env.get("MONI_C")\n', encoding="utf-8")
    (root / "docs/other.md").write_text("MONI_C\n", encoding="utf-8")
    assert check_docs.main(root) == 0
