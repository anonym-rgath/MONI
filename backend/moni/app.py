import hashlib
import logging
import secrets
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from moni import __version__, errors, netguard
from moni.agent import enroll as agent_enroll, pairing_api, push as agent_push
from moni.agent.api import agent_info, metrics_router, router
from moni.agent.autoupdate import Updater
from moni.agent.tls import TlsState
from moni.auth import admin_api, api as auth_api, audit, oidc
from moni.auth.throttle import LoginThrottle
from moni.auth.tokens import TokenStore
from moni.auth.users import UserStore
from moni.bodylimit import BodyLimitMiddleware
from moni.collector import Collector
from moni.collect.host import read_hostname
from moni.config import Settings
from moni.manager import alert_api, check_api, config_api, db, enroll_api, ingest, status_api
from moni.manager.checks import Checker
from moni.manager.api import router as manager_router
from moni.manager.ca import ManagerPki
from moni.manager.notifier import Notifier
from moni.manager.poller import Poller
from moni.manager.selfmetrics import PollStats
from moni.manager.servers import ServerStore
from moni.logs import setup_logging
from moni.ratelimit import RateLimitMiddleware
from moni.secretbox import SecretBox, SecretError
from moni.timeutil import utcnow

log = logging.getLogger("moni.app")


def create_app(settings: Settings | None = None, collector: Collector | None = None, poller: Poller | None = None,
               tls_state: TlsState | None = None, notifier: Notifier | None = None,
               checker: Checker | None = None) -> FastAPI:
    setup_logging()
    settings = settings or Settings.from_env()
    manager = settings.role == "manager"
    updater = Updater(settings) if not manager else None  # MONI_AUTO_UPDATE, Windows agent only
    own_col, own_pol, own_not = collector is None, poller is None, notifier is None
    own_chk = checker is None
    collector = collector or Collector(settings)
    box = setup_hash = manager_pki = None
    if manager:
        netguard.allow_private = settings.allow_private_targets
        try:
            db.migrate(settings.db_path)
        except RuntimeError:
            raise  # db.migrate already returns clear messages
        except (OSError, sqlite3.Error) as e:
            raise RuntimeError(f"Database could not be prepared: {e}") from None
        box = SecretBox(settings.secret_key)  # ValueError without the key in the message
        conn = db.connect(settings.db_path)
        name = read_hostname(settings.host_etc)
        try:
            if UserStore(conn, box).count() == 0:
                tok = f"setup_{secrets.token_urlsafe(24)}"
                # the only allowed exception to "no secrets in the log" (D9); only the hash is stored
                log.warning("Initial setup open: setup token %s – valid until the first admin is created", tok)
                setup_hash = hashlib.sha256(tok.encode()).digest()
            store = ServerStore(conn, box)
            store.ensure_local(name)
        except ValueError:
            if not any(s.is_local for s in store.list()):  # first start: no previous name to fall back to
                raise RuntimeError(f"Local server name '{name}' is already taken by a remote server") from None
            log.warning("Local server name '%s' is already taken by a remote server; "
                        "the local server keeps its previous name", name)
        finally:
            conn.close()
        manager_pki = ManagerPki(Path(settings.data_dir), box)
        try:
            manager_pki.ensure(utcnow())
        except SecretError:
            raise RuntimeError("Manager TLS key cannot be decrypted (MONI_SECRET_KEY changed?)") from None
        poller = poller or Poller(settings, box, collector, pki=manager_pki)
        notifier = notifier or Notifier(settings, box)
        checker = checker or Checker(settings)
    elif settings.tls == "on":
        if tls_state is None:
            tls_state = TlsState(Path(settings.data_dir))
            tls_state.ensure(utcnow())
        if not tls_state.paired:  # like the setup token, the only allowed exception to the no-secrets-in-log rule (D2)
            log.warning("Pairing code (use once): %s", tls_state.pairing_code(settings.public_url))

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        if manager:
            c = db.connect(settings.db_path)
            try:
                audit.started(c, __version__)
            finally:
                c.close()
        if own_col:
            collector.start()
        enrolling = agent_enroll.start(settings, tls_state)  # None unless an unpaired agent has MONI_ENROLL_*
        agent_tls = tls_state if settings.tls == "on" else None
        pushing = agent_push.start(settings, collector, lambda: agent_info(settings, agent_tls, updater),
                                   updater)  # needs MONI_PUSH_URL
        try:
            if manager and own_pol:
                poller.start()
            try:
                if manager and own_not:
                    notifier.start()
                if manager and own_chk:
                    checker.start()
                yield
            finally:
                if manager and own_chk:
                    checker.stop()
                if manager and own_not:
                    notifier.stop()
                if manager and own_pol:
                    poller.stop()
        finally:
            if enrolling is not None:
                enrolling.cancel()
            if pushing is not None:
                pushing.cancel()
            if own_col:
                collector.stop()

    docs = settings.api_docs
    app = FastAPI(title="Moni Manager" if manager else "Moni Agent", version=__version__,
                  docs_url="/api/v1/docs" if docs else None, openapi_url="/api/v1/openapi.json" if docs else None,
                  redoc_url=None, lifespan=lifespan)
    app.state.settings, app.state.collector = settings, collector
    app.state.tokens = TokenStore(Path(settings.data_dir) / "tokens.json")
    app.state.tls = tls_state if not manager and settings.tls == "on" else None
    app.state.updater = updater
    errors.install(app)
    if manager:
        app.state.box, app.state.poller, app.state.pki = box, poller, manager_pki
        app.state.notifier, app.state.checker = notifier, checker
        app.state.poll_stats = getattr(poller, "stats", None) or PollStats()  # test doubles have none
        app.state.setup_hash, app.state.throttle = setup_hash, LoginThrottle()
        app.state.pair_throttle = LoginThrottle(max_failures=5, window=900)  # wrong passwords per account and IP (M2)
        app.state.oidc_flows = oidc.Flows()
        app.state.enroll_throttle = LoginThrottle(max_failures=10, window=900)  # wrong enrollment tokens per IP
        app.state.push_throttle = LoginThrottle(max_failures=10, window=900)  # wrong push tokens per IP
        app.state.inbox = getattr(poller, "inbox", None) or ingest.Inbox()  # test doubles have none
        app.include_router(manager_router)
        app.include_router(enroll_api.router)
        app.include_router(ingest.router)
        app.include_router(alert_api.router)
        app.include_router(check_api.router)
        app.include_router(config_api.router)
        app.include_router(status_api.router)
        app.include_router(auth_api.router)
        app.include_router(admin_api.router)
        app.include_router(oidc.router)
    else:
        app.include_router(router)
        app.include_router(metrics_router)
        if settings.tls == "on":
            app.state.pairing_throttle = LoginThrottle(max_failures=10, window=60)
            app.include_router(pairing_api.router)
        app.add_middleware(BodyLimitMiddleware)  # no nginx in front (manager: client_max_body_size)
    app.add_middleware(RateLimitMiddleware, per_minute=settings.rate_limit_per_minute)
    if settings.cors_origins:  # last = outermost, so 429 also gets CORS headers
        app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["GET"],
                           allow_headers=["Authorization"])
    return app
