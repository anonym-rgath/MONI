import io
import os
import re
import sqlite3
import tarfile
from pathlib import Path

import pytest
from moni import cli
from moni.auth.tokens import TokenStore
from moni.auth.users import UserStore
from moni.manager import db
from moni.secretbox import SecretBox, generate_key


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("MONI_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("MONI_SECRET_KEY", generate_key())
    monkeypatch.setenv("MONI_ROLE", "manager")
    monkeypatch.setattr("moni.manager.nginx.CONF_PATH", tmp_path / "nginx" / "moni.conf")  # never the real /tmp
    return tmp_path


def add(env, *extra, tok="tok-abc\n"):
    (env / "tok").write_text(tok)
    return cli.main(["server", "add", "--name", "sau", "--url", "https://m.example", "--token-file", str(env / "tok"), *extra])


def test_cli_server_add_list_remove(env, capsys):
    assert add(env, "--header", "CF-Access-Client-Id=id1") == 0
    assert cli.main(["server", "list"]) == 0
    out = capsys.readouterr().out
    assert "sau" in out and "CF-Access-Client-Id" in out and "tok-abc" not in out and "id1" not in out
    assert cli.main(["server", "remove", "1"]) == 0
    assert cli.main(["server", "remove", "1"]) == 1


def test_cli_token_strips_one_newline_and_stdin(env, monkeypatch):
    assert add(env, tok="tok-abc\n\n") == 2  # second line break stays -> invalid
    monkeypatch.setattr("sys.stdin", io.StringIO("tok-stdin\n"))
    assert cli.main(["server", "add", "--name", "b", "--url", "https://b.example", "--token-file", "-"]) == 0


def test_cli_errors(env, capsys, monkeypatch):
    assert add(env, "--header", "broken") == 2
    assert add(env, "--header", "Authorization=x") == 2
    assert cli.main(["server", "add", "--name", "s", "--url", "https://a", "--token-file", str(env / "missing")]) == 2
    assert capsys.readouterr().err.count("Error") == 3
    monkeypatch.delenv("MONI_SECRET_KEY")
    assert cli.main(["server", "list"]) == 2


def test_cli_rejects_token_argument(env):
    with pytest.raises(SystemExit):
        cli.main(["server", "add", "--name", "a", "--url", "https://a", "--token", "x"])


def test_cli_secret_reencrypt(env, capsys):
    assert add(env) == 0
    assert cli.main(["secret", "reencrypt"]) == 0
    assert capsys.readouterr().out.splitlines()[-1] == "Re-encrypted: 1"


def test_cli_secret_reencrypt_counts_users_and_is_atomic(env, capsys, monkeypatch):
    from moni.auth.users import UserStore
    from moni.manager.servers import ServerStore
    from moni.secretbox import SecretBox
    assert add(env) == 0
    conn = db.connect(env / "moni.db")
    box = SecretBox(os.environ["MONI_SECRET_KEY"])
    u = UserStore(conn, box)
    uid = u.create("a@b.de", "", "admin", "local", password="x" * 12).id
    u.begin_totp(uid)
    assert cli.main(["secret", "reencrypt"]) == 0
    assert capsys.readouterr().out.strip().endswith("2")
    # user secret with a foreign key: rotation fails, the server stays unchanged too
    UserStore(conn, SecretBox(generate_key())).begin_totp(uid)
    before = [tuple(r) for r in conn.execute("SELECT token_enc, headers_enc FROM servers")]
    assert cli.main(["secret", "reencrypt"]) == 2
    assert before == [tuple(r) for r in conn.execute("SELECT token_enc, headers_enc FROM servers")]
    assert not conn.in_transaction
    conn.close()


def test_cli_token_scope(env, capsys):
    from moni.auth.tokens import TokenStore
    assert cli.main(["token", "create", "--name", "a", "--scope", "admin"]) == 0
    assert cli.main(["token", "create", "--name", "r"]) == 0
    assert [t.scope for t in TokenStore(env / "tokens.json").list()] == ["admin", "read"]


def _audit_rows(env):
    from moni.auth import audit
    conn = db.connect(env / "moni.db")
    try:
        return audit.entries(conn)
    finally:
        conn.close()


def _mk_user(env, kind="local"):
    db.migrate(env / "moni.db")
    conn = db.connect(env / "moni.db")
    try:
        return UserStore(conn, SecretBox(os.environ["MONI_SECRET_KEY"])).create(
            "A@b.de", "", "viewer", kind, "x" * 12 if kind == "local" else None)
    finally:
        conn.close()


def test_cli_manager_actions_are_audited(env):
    assert add(env) == 0
    assert cli.main(["server", "remove", "1"]) == 0
    assert cli.main(["token", "create", "--name", "g", "--scope", "admin"]) == 0
    tid = TokenStore(env / "tokens.json").list()[0].id
    assert cli.main(["token", "revoke", tid]) == 0
    assert cli.main(["secret", "reencrypt"]) == 0
    es = _audit_rows(env)
    assert [e["action"] for e in es] == ["secret.reencrypted", "token.revoked", "token.created", "server.removed", "server.added"]
    assert {e["actor"] for e in es} == {"cli"} and "tok-abc" not in str(es)
    assert es[2]["details"] == {"scope": "admin"} and es[4]["details"]["url"] == "https://m.example"


def test_cli_token_in_agent_role_has_no_audit(env, monkeypatch):
    monkeypatch.setenv("MONI_ROLE", "agent")
    assert cli.main(["token", "create", "--name", "g"]) == 0
    assert not (env / "moni.db").exists()


def test_cli_user_list_and_unknown_email(env, capsys):
    _mk_user(env)
    assert cli.main(["user", "list"]) == 0
    assert "a@b.de" in capsys.readouterr().out
    for cmd in (["reset-2fa"], ["unlock"], ["reset-password", "--password-file", "-"]):
        assert cli.main(["user", cmd[0], "no@x.de", *cmd[1:]]) == 1
        assert capsys.readouterr().err.strip() == "No user with the email no@x.de."


def test_cli_reset_2fa_and_unlock_audited(env, capsys):
    import time
    from moni.auth.sessions import SessionStore
    from moni.config import Settings
    u = _mk_user(env)
    conn = db.connect(env / "moni.db")
    users = UserStore(conn, SecretBox(os.environ["MONI_SECRET_KEY"]))
    users.begin_totp(u.id)
    SessionStore(conn, Settings.from_env()).create(u.id, "full", int(time.time()), None)
    conn.execute("UPDATE users SET locked_until=?, failed_logins=5 WHERE id=?", (int(time.time()) + 600, u.id))
    conn.commit()
    assert cli.main(["user", "unlock", "A@B.de"]) == 0
    assert cli.main(["user", "reset-2fa", "a@b.de"]) == 0
    assert users.get(u.id).locked_until is None and not users.get(u.id).totp_enabled
    assert users.get(u.id).enroll_until > time.time()  # N8: new enrollment deadline
    assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0
    conn.close()
    es = _audit_rows(env)
    assert [(e["actor"], e["action"], e["target"]) for e in es] == [("cli", "totp.reset", "a@b.de"), ("cli", "user.unlocked", "a@b.de")]


def test_cli_reset_password_from_stdin(env, capsys, monkeypatch):
    u = _mk_user(env)
    monkeypatch.setattr("sys.stdin", io.StringIO("short\n"))
    assert cli.main(["user", "reset-password", "a@b.de", "--password-file", "-"]) == 2
    err = capsys.readouterr().err
    assert err.startswith("Error: ") and "short" not in err
    monkeypatch.setattr("sys.stdin", io.StringIO("A-brand-new-Password\n"))
    assert cli.main(["user", "reset-password", "a@b.de", "--password-file", "-"]) == 0
    conn = db.connect(env / "moni.db")
    assert UserStore(conn, SecretBox(os.environ["MONI_SECRET_KEY"])).check_password(u.id, "A-brand-new-Password")
    conn.close()
    es = _audit_rows(env)
    assert es[0]["action"] == "password.reset" and es[0]["actor"] == "cli" and "A-brand-new-Password" not in str(es)


@pytest.mark.parametrize("cmd", [["reset-2fa"], ["reset-password", "--password-file", "-"]])
def test_cli_credential_change_and_session_end_are_atomic(env, monkeypatch, cmd):
    import time
    from moni.auth.sessions import SessionStore
    from moni.config import Settings

    def locked(*a, **kw):
        raise sqlite3.OperationalError("database is locked")
    u = _mk_user(env)
    conn = db.connect(env / "moni.db")
    users = UserStore(conn, SecretBox(os.environ["MONI_SECRET_KEY"]))
    conn.execute("UPDATE users SET totp_enc=? WHERE id=?",
                 (SecretBox(os.environ["MONI_SECRET_KEY"]).encrypt("JBSWY3DPEHPK3PXP"), u.id))
    conn.commit()
    SessionStore(conn, Settings.from_env()).create(u.id, "full", int(time.time()), None)
    monkeypatch.setattr(SessionStore, "delete_for_user", locked)
    monkeypatch.setattr("sys.stdin", io.StringIO("A-brand-new-Password\n"))
    with pytest.raises(sqlite3.OperationalError):
        cli.main(["user", cmd[0], "a@b.de", *cmd[1:]])
    assert users.check_password(u.id, "x" * 12) and users.get(u.id).totp_enabled
    assert conn.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 1
    conn.close()
    assert _audit_rows(env) == []


def test_cli_reset_password_rejects_argument(env):
    with pytest.raises(SystemExit):
        cli.main(["user", "reset-password", "a@b.de", "--password", "x"])


# --- package 4: TLS and pairing ---------------------------------------------

def test_cli_tls_init_creates_and_keeps_ca(env, capsys, monkeypatch):
    import stat

    from cryptography import x509

    from moni import pki
    from moni.config import Settings
    from moni.manager import nginx
    monkeypatch.setenv("MONI_MANAGER_HOSTNAMES", "moni.example.org,localhost")
    assert cli.main(["tls", "init"]) == 0
    tls = env / "tls"
    before = {f.name: f.read_bytes() for f in tls.iterdir()}
    assert set(before) == {"ca.crt", "ca.key.enc", "client.crt", "client.key.enc", "https.crt", "https.key"}
    san = pki.load_cert(before["https.crt"]).extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    assert san.get_values_for_type(x509.DNSName) == ["moni.example.org", "localhost"]
    conf = env / "nginx" / "moni.conf"
    assert conf.read_text() == nginx.render(Settings.from_env()) and "listen 443 ssl;" in conf.read_text()
    assert stat.S_IMODE(conf.stat().st_mode) == 0o600 and stat.S_IMODE(conf.parent.stat().st_mode) == 0o700
    assert cli.main(["tls", "init"]) == 0
    assert {f.name: f.read_bytes() for f in tls.iterdir()} == before
    assert "PRIVATE" not in capsys.readouterr().out
    monkeypatch.setenv("MONI_MANAGER_HOSTNAMES", "new.example.org")  # changed host names: new HTTPS certificate
    assert cli.main(["tls", "init"]) == 0
    assert (tls / "https.crt").read_bytes() != before["https.crt"] and (tls / "ca.crt").read_bytes() == before["ca.crt"]


def test_cli_tls_init_proxy_mode(env, monkeypatch):
    monkeypatch.setenv("MONI_TLS", "off")
    monkeypatch.setenv("MONI_TRUSTED_PROXIES", "172.18.0.0/16")
    assert cli.main(["tls", "init"]) == 0
    assert {f.name for f in (env / "tls").iterdir()} == {"ca.crt", "ca.key.enc", "client.crt", "client.key.enc"}
    conf = (env / "nginx" / "moni.conf").read_text()
    assert "listen 80;" in conf and "443" not in conf and "set_real_ip_from 172.18.0.0/16;" in conf


def test_cli_tls_init_invalid_config_writes_nothing(env, monkeypatch, capsys):
    monkeypatch.setenv("MONI_TRUSTED_PROXIES", "*")
    assert cli.main(["tls", "init"]) == 2
    assert "MONI_TRUSTED_PROXIES" in capsys.readouterr().err and not (env / "nginx").exists()


def test_cli_server_add_needs_exactly_one_secret_source(env, capsys):
    (env / "tok").write_text("t\n")
    with pytest.raises(SystemExit):
        cli.main(["server", "add", "--name", "a", "--url", "https://a"])
    with pytest.raises(SystemExit):
        cli.main(["server", "add", "--name", "a", "--url", "https://a", "--token-file", str(env / "tok"),
                  "--pairing-code-file", str(env / "tok")])
    assert cli.main(["server", "add", "--name", "a", "--token-file", str(env / "tok")]) == 2
    assert "URL missing" in capsys.readouterr().err


def test_cli_server_add_by_pairing_code(env, agent_tls_server, monkeypatch, capsys, caplog):
    mgr = env / "mgr"
    mgr.mkdir()
    monkeypatch.setenv("MONI_DATA_DIR", str(mgr))  # agent_tls_server uses env/tls
    (env / "bad").write_text("broken\n")
    assert cli.main(["server", "add", "--name", "pi", "--url", agent_tls_server.url, "--pairing-code-file", str(env / "bad")]) == 2
    assert "Pairing code is invalid" in capsys.readouterr().err
    monkeypatch.setattr("sys.stdin", io.StringIO(agent_tls_server.code + "\n"))
    assert cli.main(["server", "add", "--name", "pi", "--url", agent_tls_server.url, "--pairing-code-file", "-"]) == 0
    assert agent_tls_server.state.paired
    assert cli.main(["server", "list"]) == 0
    out = capsys.readouterr().out
    assert "pi" in out and "mtls" in out
    es = _audit_rows(mgr)
    assert es[0]["action"] == "server.added" and es[0]["details"] == {"url": agent_tls_server.url, "security": "mtls",
                                                                       "header_names": []}
    token = agent_tls_server.code.split(":")[2]
    assert token not in out + caplog.text + str(es)
    # second attempt: the fingerprint no longer matches (new certificate) -> fixed text, no entry
    (env / "code").write_text(agent_tls_server.code)
    assert cli.main(["server", "add", "--name", "pi2", "--url", agent_tls_server.url, "--pairing-code-file", str(env / "code")]) == 2
    assert "Agent fingerprint does not match the pairing code" in capsys.readouterr().err


def _tls_files(env):
    return {f.name: f.read_bytes() for f in (env / "tls").iterdir()}


def test_reencrypt_rotates_tls_keys_atomically(env, capsys, monkeypatch):
    from moni.manager.ca import ManagerPki
    from moni.timeutil import utcnow
    old = os.environ["MONI_SECRET_KEY"]
    assert add(env) == 0 and cli.main(["tls", "init"]) == 0
    uid = _mk_user(env).id
    new = generate_key()
    monkeypatch.setenv("MONI_SECRET_KEY", f"{new},{old}")
    # simulated DB error: user secret with a foreign key, rotation fails within the transaction
    conn = db.connect(env / "moni.db")
    UserStore(conn, SecretBox(generate_key())).begin_totp(uid)
    conn.close()
    before = _tls_files(env)
    capsys.readouterr()
    assert cli.main(["secret", "reencrypt"]) == 2
    assert _tls_files(env) == before and not list((env / "tls").glob("*.tmp"))
    # without the broken entry: server, TLS keys (2) re-encrypted
    conn = db.connect(env / "moni.db")
    conn.execute("UPDATE users SET totp_pending_enc=NULL")
    conn.commit()
    conn.close()
    assert cli.main(["secret", "reencrypt"]) == 0
    assert capsys.readouterr().out.strip().endswith("3")
    after = _tls_files(env)
    assert after["ca.crt"] == before["ca.crt"] and after["ca.key.enc"] != before["ca.key.enc"]
    assert after["client.key.enc"] != before["client.key.enc"] and not list((env / "tls").glob("*.tmp"))
    ManagerPki(env, SecretBox(new)).ensure(utcnow())  # readable only with the new key now


def test_reencrypt_db_error_aborts_tls_files(env, monkeypatch, capsys):
    from moni.manager import ca
    assert cli.main(["tls", "init"]) == 0
    calls = []
    real = ca.ManagerPki.prepare_reencrypt

    def spy(self):
        n, commit, abort = real(self)
        return n, commit, lambda: calls.append("abort") or abort()

    monkeypatch.setattr(ca.ManagerPki, "prepare_reencrypt", spy)
    monkeypatch.setattr("moni.cli.oidc.reencrypt", lambda conn, box: (_ for _ in ()).throw(sqlite3.OperationalError("x")))
    with pytest.raises(sqlite3.OperationalError):
        cli.main(["secret", "reencrypt"])
    assert calls == ["abort"] and not list((env / "tls").glob("*.tmp"))


def test_token_create_audit_failure_no_orphan(env, monkeypatch, capsys):
    def boom(*a, **k):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr("moni.auth.audit.record", boom)
    assert cli.main(["token", "create", "--name", "g"]) == 1
    cap = capsys.readouterr()
    assert "Traceback" not in cap.err and cap.err.startswith("Error: ") and "moni_" not in cap.out + cap.err
    assert TokenStore(env / "tokens.json").list() == []


def test_user_group_refused_in_agent_role(env, monkeypatch, capsys):
    monkeypatch.setenv("MONI_ROLE", "agent")
    assert cli.main(["user", "list"]) == 2
    assert "only in the manager role" in capsys.readouterr().err
    assert not (env / "moni.db").exists()


def test_argon2_outside_write_lock(env, monkeypatch):
    _mk_user(env)
    order = []
    real = db.connect

    def connect(*a, **k):
        conn = real(*a, **k)
        conn.set_trace_callback(lambda sql: order.append("begin") if sql.startswith("BEGIN IMMEDIATE") else None)
        return conn
    monkeypatch.setattr(db, "connect", connect)
    real_hash = cli.UserStore.prepare_password
    monkeypatch.setattr(cli.UserStore, "prepare_password",
                        lambda self, *a: (order.append("hash"), real_hash(self, *a))[1])
    monkeypatch.setattr("sys.stdin", io.StringIO("A-brand-new-Password\n"))
    assert cli.main(["user", "reset-password", "a@b.de", "--password-file", "-"]) == 0
    assert order == ["hash", "begin"]


@pytest.mark.parametrize("exc", [sqlite3.OperationalError("locked"), OSError("disk"), RuntimeError("x"), ValueError("broken")])
def test_token_create_audit_failure_any_error_no_orphan(env, monkeypatch, capsys, exc):
    def boom(*a, **k):
        raise exc
    monkeypatch.setattr("moni.auth.audit.record", boom)
    assert cli.main(["token", "create", "--name", "g"]) == 1
    cap = capsys.readouterr()
    assert "Traceback" not in cap.err and "moni_" not in cap.out + cap.err
    assert TokenStore(env / "tokens.json").list() == []


def test_token_create_audit_and_revoke_failure_names_id(env, monkeypatch, capsys):
    def boom(*a, **k):
        raise OSError("disk")
    monkeypatch.setattr("moni.auth.audit.record", boom)
    monkeypatch.setattr(TokenStore, "revoke", boom)
    assert cli.main(["token", "create", "--name", "g"]) == 1
    cap = capsys.readouterr()
    tid = TokenStore(env / "tokens.json").list()[0].id
    assert f"token {tid} could not be revoked" in cap.err and "moni_" not in cap.out + cap.err
    assert cap.out == ""


def test_token_revoke_audit_failure(env, monkeypatch, capsys):
    assert cli.main(["token", "create", "--name", "g"]) == 0
    tid = TokenStore(env / "tokens.json").list()[0].id
    capsys.readouterr()

    def boom(*a, **k):
        raise sqlite3.OperationalError("locked")
    monkeypatch.setattr("moni.auth.audit.record", boom)
    assert cli.main(["token", "revoke", tid]) == 1
    cap = capsys.readouterr()
    assert "Traceback" not in cap.err and "audit entry is missing" in cap.err
    assert TokenStore(env / "tokens.json").list() == []


def _archive(capsys) -> Path:
    return Path(capsys.readouterr().out.strip())


def _members(path: Path) -> set[str]:
    with tarfile.open(path) as tar:
        return {m.name for m in tar.getmembers()}


def _restored_db(path: Path, into: Path) -> sqlite3.Connection:
    with tarfile.open(path) as tar:
        tar.extract("moni.db", into, filter="data")
    return sqlite3.connect(into / "moni.db")


def test_cli_backup_writes_one_private_archive(env, capsys):
    db.migrate(env / "moni.db")
    (env / "tls").mkdir()
    (env / "tls" / "ca.crt").write_text("crt")
    (env / "tokens.json").write_text("[]")
    (env / "moni.db.bak-v1-20260101000000").write_bytes(b"copy from before a migration")
    assert cli.main(["backup"]) == 0
    path = _archive(capsys)
    assert path.parent == env / "backups" and re.fullmatch(r"moni-backup-\d{14}\.tgz", path.name)
    assert path.stat().st_mode & 0o777 == 0o600  # holds the HTTPS key in plain text
    assert list((env / "backups").iterdir()) == [path]  # no temporary files left
    assert _members(path) == {"moni.db", "tls", "tls/ca.crt", "tokens.json"}
    src, copy = sqlite3.connect(env / "moni.db"), _restored_db(path, env / "restored")
    try:
        assert copy.execute("PRAGMA user_version").fetchone() == src.execute("PRAGMA user_version").fetchone()
    finally:
        src.close()
        copy.close()


def test_cli_backup_copies_what_is_still_in_the_wal(env, capsys):
    db.migrate(env / "moni.db")
    conn = db.connect(env / "moni.db")  # stays open, so nothing is checkpointed into moni.db itself
    try:
        conn.execute("CREATE TABLE probe (x TEXT)")
        conn.execute("INSERT INTO probe VALUES ('fresh')")
        conn.commit()
        assert (env / "moni.db-wal").stat().st_size > 0
        assert cli.main(["backup"]) == 0
    finally:
        conn.close()
    copy = _restored_db(_archive(capsys), env / "restored")
    try:
        assert copy.execute("SELECT x FROM probe").fetchall() == [("fresh",)]
    finally:
        copy.close()


def test_cli_backup_to_another_folder_leaves_older_backups_out(env, tmp_path_factory, capsys):
    db.migrate(env / "moni.db")
    (env / "backups").mkdir()
    (env / "backups" / "moni-backup-20260101000000.tgz").write_bytes(b"older archive")
    other = tmp_path_factory.mktemp("offsite") / "moni"
    assert cli.main(["backup", "--dir", str(other)]) == 0
    path = _archive(capsys)
    assert path.is_absolute() and path.parent == other
    names = _members(path)
    assert "moni.db" in names and not any(n.startswith("backups") for n in names)


def test_cli_backup_refusals(env, monkeypatch, capsys):
    assert cli.main(["backup"]) == 2  # no database yet, and none is created
    assert not (env / "moni.db").exists()
    db.migrate(env / "moni.db")
    assert cli.main(["backup", "--dir", str(env)]) == 2
    monkeypatch.setenv("MONI_ROLE", "agent")
    assert cli.main(["backup"]) == 2
    err = capsys.readouterr().err
    assert "No database" in err and "data directory itself" in err and "manager role" in err
    assert not (env / "backups").exists()
