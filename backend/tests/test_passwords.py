import pytest

from moni.auth.passwords import check_policy, dummy_verify, hash_password, verify_password


def test_hash_is_argon2id_phc_and_verifies():
    h = hash_password("correct-horse-battery")
    assert h.startswith("$argon2id$") and "m=19456" in h and "t=2" in h and "p=1" in h
    assert verify_password("correct-horse-battery", h) and not verify_password("wrong-wrong-wrong", h)


def test_same_password_different_salt():
    assert hash_password("x" * 12) != hash_password("x" * 12)


@pytest.mark.parametrize("phc", ["", "broken", "$argon2id$v=19$m=1$", "$2b$12$abcdefghijklmnopqrstuv"])
def test_verify_never_raises(phc):
    assert verify_password("irgendwas-langes", phc) is False


@pytest.mark.parametrize("pw,msg", [("short", "at least 12"), ("a" * 257, "at most 256"), ("Admin@Example.org", "email")])
def test_policy(pw, msg):
    with pytest.raises(ValueError, match=msg):
        check_policy(pw, "admin@example.org")


def test_dummy_verify_runs():
    dummy_verify("egal")  # darf nichts werfen


@pytest.mark.parametrize("pw", ["\ud800" + "x" * 12, "x" * 12 + "\udfff", "\ud800"])
def test_policy_rejects_lone_surrogates_without_echo(pw):
    with pytest.raises(ValueError, match="^Password contains invalid characters$"):
        check_policy(pw, "a@b.de")
