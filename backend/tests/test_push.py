import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from moni.manager import alert_channels as ac
from moni.manager import db, push
from moni.manager.alert_channels import ChannelStore, SendError, deliver, payload
from moni.secretbox import SecretBox, generate_key

EVENT = {"event": "firing", "severity": "critical", "rule_name": "Check failed", "server_name": "pi",
         "key": '{"check":"Website"}', "value": 0.0, "threshold": 1.0, "reason": None, "ts": 1_700_000_000}
TG = "123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef"


@pytest.fixture
def conn(tmp_path):
    p = tmp_path / "moni.db"
    db.migrate(p)
    c = db.connect(p)
    yield c
    c.close()


@pytest.fixture
def st(conn):
    return ChannelStore(conn, SecretBox(generate_key()))


@pytest.fixture
def receiver():
    got = []

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            got.append((self.path, dict(self.headers), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(403 if "/fail" in self.path else 200)
            self.end_headers()

        def log_message(self, *a):
            pass
    httpd = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_port}", got
    httpd.shutdown()
    httpd.server_close()


@pytest.mark.parametrize("data, config, secrets, hint", [
    ({"kind": "ntfy", "topic": "moni-alerts", "token": "tk_abc"}, {"server_url": "https://ntfy.sh"},
     {"topic": "moni-alerts", "token": "tk_abc"}, "https://ntfy.sh"),
    ({"kind": "telegram", "token": TG, "chat_id": "-100123"}, {"chat_id": "-100123"}, {"token": TG}, "chat -100123"),
    ({"kind": "discord", "url": "https://discord.com/api/webhooks/1/SECRET"}, {},
     {"url": "https://discord.com/api/webhooks/1/SECRET"}, "https://discord.com/…"),
    ({"kind": "pushover", "token": "a" * 30, "user_key": "u" * 30}, {}, {"token": "a" * 30, "user_key": "u" * 30},
     "api.pushover.net"),
    ({"kind": "gotify", "server_url": "https://gotify.example.org/", "token": "Axyz"},
     {"server_url": "https://gotify.example.org"}, {"token": "Axyz"}, "https://gotify.example.org"),
])
def test_create_stores_settings_and_secrets(st, data, config, secrets, hint):
    c = st.create({"name": data["kind"], **data}, 1)
    assert (c.kind, c.config, c.url_hint) == (data["kind"], config, hint)
    assert st.secrets(c.id) == secrets
    for s in secrets.values():
        assert s not in repr(c)


@pytest.mark.parametrize("data, text", [
    ({"kind": "ntfy"}, "Topic missing"),
    ({"kind": "ntfy", "topic": "has space"}, "Topic"),
    ({"kind": "telegram", "token": TG}, "Chat ID"),
    ({"kind": "telegram", "token": "nope", "chat_id": "1"}, "Bot token"),
    ({"kind": "discord"}, "Webhook URL missing"),
    ({"kind": "slack", "url": "ftp://example.org"}, "must start with http"),
    ({"kind": "pushover", "token": "a" * 30}, "User key missing"),
    ({"kind": "gotify", "token": "x"}, "Server URL"),
    ({"kind": "gotify", "token": "x", "server_url": "https://u:p@example.org"}, "Server URL"),
    ({"kind": "sms"}, "Channel kind must be one of"),
])
def test_validation(st, data, text):
    with pytest.raises(ValueError, match=text):
        st.create({"name": "x", **data}, 1)


def test_update_keeps_secrets_and_drops_foreign_ones(st):
    c = st.create({"name": "tg", "kind": "telegram", "token": TG, "chat_id": "42", "hmac_secret": "nope"}, 1)
    assert st.secrets(c.id) == {"token": TG}
    u = st.update(c.id, {"chat_id": "@moni_alerts"})
    assert u.config == {"chat_id": "@moni_alerts"} and st.secrets(c.id) == {"token": TG}


def test_messages_per_kind():
    body = payload(EVENT, "Moni")
    url, data, headers = push.request("ntfy", {"server_url": "https://ntfy.sh"}, {"topic": "t", "token": "k"}, body)
    assert url == "https://ntfy.sh/" and data["topic"] == "t" and data["priority"] == 5
    assert data["title"] == "[CRITICAL] Check failed on pi (check=Website): 0 (threshold 1)"
    assert data["message"] == "Fired. Manager Moni, 2023-11-14T22:13:20Z." and headers == {"Authorization": "Bearer k"}
    url, data, _ = push.request("telegram", {"chat_id": "1"}, {"token": TG}, body)
    assert url == f"https://api.telegram.org/bot{TG}/sendMessage" and data["text"].startswith("[CRITICAL]")
    _, data, _ = push.request("discord", {}, {"url": "https://discord.com/x"}, payload({**EVENT, "event": "resolved"}, "M"))
    assert data["embeds"][0]["color"] == 0x188038
    _, data, _ = push.request("slack", {}, {"url": "https://hooks.slack.com/x"}, body)
    assert data["attachments"][0]["color"] == "#d93025"
    _, data, _ = push.request("teams", {}, {"url": "https://example.org/x"}, body)
    assert data["attachments"][0]["content"]["body"][0]["color"] == "Attention"
    _, data, _ = push.request("pushover", {}, {"token": "a", "user_key": "u"}, body)
    assert (data["token"], data["user"], data["priority"]) == ("a", "u", 1)
    url, data, headers = push.request("gotify", {"server_url": "https://g.example.org"}, {"token": "x"},
                                      payload({**EVENT, "severity": "warning"}, "M"))
    assert url == "https://g.example.org/message" and data["priority"] == 5 and headers == {"X-Gotify-Key": "x"}


def test_long_titles_keep_details_in_the_message():
    body = payload({**EVENT, "key": json.dumps({"mountpoint": "/srv/" + "deep/" * 60})}, "M")
    _, data, _ = push.request("discord", {}, {"url": "https://discord.com/x"}, body)
    embed = data["embeds"][0]
    assert len(embed["title"]) == 256 and embed["title"].endswith("…")
    assert "(threshold 1)" in embed["description"] and embed["description"].endswith("Manager M, 2023-11-14T22:13:20Z.")
    _, data, _ = push.request("pushover", {}, {"token": "a", "user_key": "u"}, body)
    assert len(data["title"]) == 250 and "(threshold 1)" in data["message"]


def test_deliver_posts_json_and_maps_errors(st, receiver):
    base, got = receiver
    c = st.create({"name": "n", "kind": "ntfy", "server_url": base, "topic": "alerts"}, 1)
    deliver(c, st.secrets(c.id), EVENT, "Moni")
    path, headers, data = got[0]
    assert path == "/" and data["topic"] == "alerts" and "Authorization" not in headers
    g = st.create({"name": "g", "kind": "gotify", "server_url": base + "/fail", "token": "x"}, 1)
    with pytest.raises(SendError) as e:
        deliver(g, st.secrets(g.id), EVENT, "Moni")
    assert ac.error_text(e.value) == "Service responds with HTTP 403"


def test_migration_keeps_channels_and_outbox(tmp_path, monkeypatch):
    p = tmp_path / "moni.db"
    only = tmp_path / "mig"
    only.mkdir()
    for f in db.MIGRATIONS_DIR.glob("*.sql"):
        if int(f.name[:4]) <= 12:
            (only / f.name).write_text(f.read_text())
    monkeypatch.setattr(db, "MIGRATIONS_DIR", only)
    db.migrate(p)
    c = db.connect(p)
    c.execute("INSERT INTO servers (id, name, created_at) VALUES (1, 's', 0)")
    c.execute("INSERT INTO alert_channels (id, name, kind, config, created_at) VALUES (7, 'hook', 'webhook', '{}', 0)")
    c.execute("INSERT INTO alert_events (id, ts, rule_name, server_name, key, event) VALUES (1, 0, 'r', 's', '{}', 'firing')")
    c.execute("INSERT INTO alert_outbox (event_id, channel_id, next_try, created_at) VALUES (1, 7, 0, 0)")
    c.commit()
    c.close()
    monkeypatch.undo()
    assert db.migrate(p) >= 13
    c = db.connect(p)
    try:
        assert c.execute("SELECT name FROM alert_channels").fetchall()[0][0] == "hook"
        assert c.execute("SELECT channel_id FROM alert_outbox").fetchone()[0] == 7
        c.execute("DELETE FROM alert_channels WHERE id=7")  # the cascade still works after the rebuild
        assert c.execute("SELECT COUNT(*) FROM alert_outbox").fetchone()[0] == 0
    finally:
        c.close()


def test_api_creates_push_channel_without_leaking_secrets(mgr_app, make_user, login_cookie):
    from fastapi.testclient import TestClient

    from moni.auth.sessions import COOKIE
    c = TestClient(mgr_app, base_url="https://testserver")
    cookie, csrf = login_cookie(make_user("admin"))
    c.cookies.set(COOKIE, cookie)
    c.headers["X-CSRF-Token"] = csrf
    r = c.post("/api/v1/alert-channels", json={"name": "Phone", "kind": "telegram", "token": TG, "chat_id": "42"})
    assert r.status_code == 201, r.text
    assert TG not in r.text and r.json()["url_hint"] == "chat 42"
    r = c.patch(f"/api/v1/alert-channels/{r.json()['id']}", json={"chat_id": "43", "token": TG[:-1] + "X"})
    assert r.status_code == 200 and r.json()["config"] == {"chat_id": "43"}
    assert TG[:10] not in json.dumps(c.get("/api/v1/audit").json())
    assert c.post("/api/v1/alert-channels", json={"name": "x", "kind": "telegram", "chat_id": "1"}).json()["code"] \
        == "invalid_input"
