import argparse
import json
import time
import sqlite3
import sys
import tarfile
from datetime import timedelta
from pathlib import Path

from .agent.tls import TlsError, TlsState
from .auth import audit, oidc
from .auth.sessions import SessionStore
from .auth.tokens import TokenStore
from .auth.users import UserStore
from .config import Settings
from .fsutil import write_private
from .manager import backup, config_io, db, nginx, pairing
from .manager.alert_channels import ChannelStore
from .manager.ca import ManagerPki
from .manager.pairing import PairingError
from .manager.servers import ServerStore
from .secretbox import SecretBox, SecretError, generate_key
from .timeutil import utcnow


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="moni.cli")
    g = p.add_subparsers(dest="group", required=True)
    sec = g.add_parser("secret").add_subparsers(dest="cmd", required=True)
    sec.add_parser("generate")
    sec.add_parser("reencrypt")
    sv = g.add_parser("server").add_subparsers(dest="cmd", required=True)
    a = sv.add_parser("add", allow_abbrev=False)  # otherwise --token would count as --token-file
    a.add_argument("--name", required=True)
    a.add_argument("--url", help="optional with a pairing code if it contains the URL")
    src = a.add_mutually_exclusive_group(required=True)
    src.add_argument("--token-file", help="file with the agent token, '-' for stdin (token mode)")
    src.add_argument("--pairing-code-file", help="file with the pairing code, '-' for stdin (mTLS)")
    a.add_argument("--header", action="append", default=[], metavar="NAME=VALUE")
    sv.add_parser("list")
    sv.add_parser("remove").add_argument("id", type=int)
    t = g.add_parser("token").add_subparsers(dest="cmd", required=True)
    c = t.add_parser("create")
    c.add_argument("--name", required=True)
    c.add_argument("--scope", choices=["read", "admin"], default="read")
    c.add_argument("--expires-days", type=int)
    t.add_parser("list")
    t.add_parser("revoke").add_argument("id")
    u = g.add_parser("user").add_subparsers(dest="cmd", required=True)
    u.add_parser("list")
    rp = u.add_parser("reset-password", allow_abbrev=False)  # password never as an argument (shell history)
    rp.add_argument("email")
    rp.add_argument("--password-file", required=True, help="file with the new password, '-' for stdin")
    u.add_parser("reset-2fa").add_argument("email")
    u.add_parser("unlock").add_argument("email")
    cf = g.add_parser("config").add_subparsers(dest="cmd", required=True)
    cf.add_parser("export")
    ci = cf.add_parser("import")
    ci.add_argument("file", help="JSON file from config export, - for standard input")
    ci.add_argument("--apply", action="store_true", help="apply the changes (default: only show them)")
    g.add_parser("backup").add_argument("--dir", help="target folder (default: backups/ in the data directory)")
    g.add_parser("openapi").add_argument("--role", choices=["agent", "manager"], required=True)
    g.add_parser("tls").add_subparsers(dest="cmd", required=True).add_parser("init")
    pr = g.add_parser("pair").add_subparsers(dest="cmd", required=True)
    pr.add_parser("code")
    pr.add_parser("reset")
    return p


def _read_token(path: str) -> str:
    text = sys.stdin.read() if path == "-" else Path(path).read_text(encoding="utf-8")
    # exactly one trailing line break; everything else is checked by ServerStore.add
    return text.removesuffix("\n").removesuffix("\r") if text.endswith("\n") else text


_ACTOR = "cli"


def _user(args, settings: Settings, conn, box) -> int:
    users = UserStore(conn, box)
    if args.cmd == "list":
        for u in users.list():
            print(f"{u.id}  {u.email}  {u.role}  {u.kind}  {'disabled' if u.disabled else 'active'}")
        return 0
    user = users.by_email(args.email)
    if user is None:
        print(f"No user with the email {args.email}.", file=sys.stderr)
        return 1
    if args.cmd != "unlock" and user.kind != "local":
        raise ValueError("Only possible for local accounts")
    if args.cmd == "reset-password":  # read and hash before the transaction: stdin and Argon2 must not hold the write lock
        try:
            pw = _read_token(args.password_file)
        except (OSError, UnicodeDecodeError):
            raise ValueError("Password file not readable") from None
        pw_hash = users.prepare_password(user.id, pw)  # rule texts never name the password
    with users._tx(immediate=True):  # change, sessions and audit together or not at all
        if args.cmd == "unlock":
            users.unlock(user.id)
            action = "user.unlocked"
        else:
            if args.cmd == "reset-password":
                users.store_password(user.id, pw_hash)
                action = "password.reset"
            else:
                users.reset_totp(user.id)
                action = "totp.reset"
            users.start_enrollment(user.id, int(time.time()))  # N8: as in the admin API
            SessionStore(conn, settings).delete_for_user(user.id)
        audit.record(conn, _ACTOR, action, target=user.email)
    print(f"{action}: {user.email}")
    return 0


def _cli_audit(settings: Settings, action: str, target: str, details: dict | None = None) -> None:
    """Audit for token commands; only in the manager role, the agent has no DB."""
    if settings.role == "manager":
        db.migrate(settings.db_path)
        conn = db.connect(settings.db_path)
        try:
            audit.record(conn, _ACTOR, action, target=target, details=details)
        finally:
            conn.close()


def _tls_init(s: Settings, mpki: ManagerPki) -> int:
    """At container start before nginx: CA, client and HTTPS certificate, then the nginx configuration (D7, D8)."""
    conf = nginx.render(s)
    now = utcnow()
    mpki.ensure(now)
    if s.tls == "on":
        mpki.ensure_https(s.manager_hostnames, now)
    nginx.CONF_PATH.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    write_private(nginx.CONF_PATH, conf.encode())
    print("Manager CA, certificates and nginx configuration are ready.")
    return 0


def _config(args, conn, box) -> int:
    """Export to standard output; import shows the plan and applies it only with --apply."""
    if args.cmd == "export":
        doc = config_io.export(conn, box)
        audit.record(conn, _ACTOR, "config.exported", details={k: len(doc[k]) for k in config_io.SECTIONS})
        sys.stdout.write(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
        return 0
    try:
        raw = sys.stdin.read() if args.file == "-" else Path(args.file).read_text(encoding="utf-8")
        doc = json.loads(raw)
    except (OSError, UnicodeDecodeError):
        raise ValueError("Configuration file not readable") from None
    except json.JSONDecodeError:
        raise ValueError("The file is not valid JSON") from None
    out = config_io.import_config(conn, box, doc, int(time.time()), apply=args.apply)
    for e in out["entries"]:
        if e["action"] != "unchanged":
            print(f"{e['action']:<9} {e['section']}: {e['name'] or '?'}" + (f" ({e['reason']})" if "reason" in e else ""))
    print(", ".join(f"{v} {k}" for k, v in out["summary"].items()))
    if out["summary"]["error"]:
        print("Nothing was changed: fix the errors first.", file=sys.stderr)
        return 1
    if out["applied"]:
        audit.record(conn, _ACTOR, "config.imported", details={k: v for k, v in out["summary"].items() if v})
        print("Applied.")
    else:
        print("Nothing changed yet; run again with --apply.")
    return 0


def _manager(args) -> int:
    try:
        s = Settings.from_env()
        if not s.secret_key:
            raise ValueError("MONI_SECRET_KEY missing – generate with: python -m moni.cli secret generate")
        if args.group in ("user", "config") and s.role != "manager":  # before db.migrate: otherwise the agent role would create a moni.db
            raise ValueError("Users exist only in the manager role")
        db.migrate(s.db_path)
        conn = db.connect(s.db_path)
        try:
            box = SecretBox(s.secret_key)
            store = ServerStore(conn, box)
            mpki = ManagerPki(Path(s.data_dir), box)
            if args.group == "user":
                return _user(args, s, conn, box)
            if args.group == "config":
                return _config(args, conn, box)
            if args.group == "tls":
                return _tls_init(s, mpki)
            if args.group == "secret":
                # TLS keys first as temporary files, put in place only after the DB commit (D4)
                n_tls, commit_files, abort_files = mpki.prepare_reencrypt()
                try:
                    conn.execute("BEGIN IMMEDIATE")  # one transaction for all secrets: if one rotation fails, everything stays unchanged
                    n = store.reencrypt_all() + UserStore(conn, box).reencrypt_all() + oidc.reencrypt(conn, box) + ChannelStore(conn, box).reencrypt_all() + n_tls
                    conn.commit()
                except BaseException:
                    conn.rollback()
                    abort_files()
                    raise
                commit_files()
                audit.record(conn, _ACTOR, "secret.reencrypted")
                print(f"Re-encrypted: {n}")
            elif args.cmd == "add" and args.pairing_code_file is not None:
                if args.header:
                    raise ValueError("--header is only available with --token-file")
                try:
                    code = _read_token(args.pairing_code_file)
                except (OSError, UnicodeDecodeError):
                    raise ValueError("Pairing code file not readable") from None
                mpki.ensure(utcnow())
                srv = pairing.add_server(store, mpki, args.name, code, args.url, utcnow(), s.poll_timeout_seconds)
                audit.record(conn, _ACTOR, "server.added", target=srv.name,
                             details={"url": srv.url, "security": srv.security, "header_names": srv.header_names})
                print(f"Server {srv.id} ({srv.name}) paired and added.")
            elif args.cmd == "add":
                if not args.url:
                    raise ValueError("URL missing (--url)")
                headers = {}
                for h in args.header:
                    k, sep, v = h.partition("=")
                    if not sep:
                        raise ValueError("--header expects NAME=VALUE")
                    headers[k] = v
                try:
                    token = _read_token(args.token_file)
                except (OSError, UnicodeDecodeError):
                    raise ValueError("Token file not readable") from None
                srv = store.add(args.name, args.url, token, headers)
                audit.record(conn, _ACTOR, "server.added", target=srv.name,
                             details={"url": srv.url, "security": srv.security, "header_names": srv.header_names})
                print(f"Server {srv.id} ({srv.name}) added.")
            elif args.cmd == "list":
                for v in store.list():
                    print(f"{v.id}  {v.name}  {v.url or 'local'}  {v.security}  {v.status}  {','.join(v.header_names) or '-'}")
            elif (old := store.get(args.id)) is None or not store.delete(args.id):
                print(f"No server with ID {args.id}.", file=sys.stderr)
                return 1
            else:
                audit.record(conn, _ACTOR, "server.removed", target=old.name)
                print(f"Server {args.id} removed.")
        finally:
            conn.close()
    except (OSError, RuntimeError, ValueError, SecretError, PairingError) as e:
        print(f"Error: {e}", file=sys.stderr)
        return 2
    return 0


def _backup(args) -> int:
    """Prints only the archive's path, so scripts can pick it up; never migrates the database."""
    try:
        s = Settings.from_env()
        print(backup.create(s, Path(args.dir) if args.dir else Path(s.data_dir) / "backups"))
    except (OSError, RuntimeError, ValueError, sqlite3.Error, tarfile.TarError) as e:
        print(f"Error: {e}", file=sys.stderr)
        return 2
    return 0


def _pair(args) -> int:
    try:
        s = Settings.from_env()
        if s.role != "agent" or s.tls != "on":
            raise ValueError("Pairing is only available on the agent with MONI_TLS=on.")
        st = TlsState(Path(s.data_dir))
        if args.cmd == "reset":
            print(st.reset(utcnow(), s.public_url))
            print("Please restart the agent: " + ("Restart-Service MoniAgent" if sys.platform == "win32"
                                                  else "docker compose restart moni-agent"))
            return 0
        st.ensure(utcnow())
        code = st.pairing_code(s.public_url)
    except (OSError, ValueError, TlsError) as e:  # ssl.SSLError is an OSError
        print(f"Error: {e}", file=sys.stderr)
        return 2
    if code is None:
        print("Agent is already paired.", file=sys.stderr)
        return 1
    print(code)
    return 0


def openapi_json(role: str) -> str:
    """OpenAPI specification of the role (D8): without lifespan, without network, data only in a throwaway directory."""
    import json
    import logging
    import tempfile
    from types import SimpleNamespace

    from .app import create_app

    logging.disable(logging.CRITICAL)  # otherwise create_app logs a setup token to stderr
    with tempfile.TemporaryDirectory() as tmp:
        env = {"MONI_ROLE": role, "MONI_DATA_DIR": tmp, "MONI_TLS": "on" if role == "agent" else "off",
               "MONI_SECRET_KEY": generate_key()}
        # agent with TLS so the pairing routes appear in the document; the test double replaces certificates
        app = create_app(Settings.from_env(env), tls_state=SimpleNamespace(paired=True) if role == "agent" else None)
        return json.dumps(app.openapi(), sort_keys=True, indent=2, ensure_ascii=False) + "\n"


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    if args.group == "secret" and args.cmd == "generate":  # needs neither configuration nor data directory
        print(generate_key())
        return 0
    if args.group == "openapi":
        sys.stdout.write(openapi_json(args.role))
        return 0
    if args.group in ("server", "secret", "user", "tls", "config"):
        return _manager(args)
    if args.group == "pair":
        return _pair(args)
    if args.group == "backup":
        return _backup(args)
    try:
        settings = Settings.from_env()
        store = TokenStore(Path(settings.data_dir) / "tokens.json")
        if args.cmd == "create":
            if args.expires_days is not None and args.expires_days < 1:
                print("Error: --expires-days must be at least 1.", file=sys.stderr)
                return 2
            exp = utcnow() + timedelta(days=args.expires_days) if args.expires_days is not None else None
            tok, plain = store.create(args.name, args.scope, expires_at=exp)
            try:
                _cli_audit(settings, "token.created", tok.id, {"scope": tok.scope})
            except (sqlite3.Error, OSError, RuntimeError, ValueError):  # no token without audit: otherwise an orphaned, never shown token would stay valid
                try:
                    store.revoke(tok.id)
                except (OSError, RuntimeError, ValueError):
                    print(f"Error: audit entry not possible, and token {tok.id} could not be revoked. "
                          f"Revoke it immediately: python -m moni.cli token revoke {tok.id}", file=sys.stderr)
                    return 1
                print("Error: audit entry not possible, the token was not created.", file=sys.stderr)
                return 1
            print("Token is shown only now.")
            print(plain)
        elif args.cmd == "list":
            for t in store.list():
                print(f"{t.id}  {t.name}  {t.scope}  created {t.created_at}  expires {t.expires_at or 'never'}  "
                      f"last used {t.last_used_at or 'never'}")
        else:
            if not store.revoke(args.id):
                print(f"No token with ID {args.id}.", file=sys.stderr)
                return 1
            print(f"Token {args.id} revoked.")
            try:
                _cli_audit(settings, "token.revoked", args.id)
            except (sqlite3.Error, OSError, ValueError):
                print("Error: the token is revoked, but the audit entry is missing.", file=sys.stderr)
                return 1
    except (OSError, RuntimeError, ValueError) as e:
        print(f"Error: token file or configuration not usable ({e}). Does the data directory exist and is it writable?", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
